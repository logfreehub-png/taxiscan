from rest_framework import generics, viewsets, permissions, status
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.views import APIView
from django.db import IntegrityError, transaction as db_transaction
from django.db.models import F
from django.utils import timezone
from datetime import timedelta
import uuid

from .models import (
    Subscription,
    SubscriptionStatus,
    Transaction,
    TransactionStatus,
    PaymeState,
    Card,
    subscription_price_uzs,
    free_trial_days,
)
from .payme import checkout_url
from .serializers import (
    SubscriptionSerializer,
    TransactionSerializer,
    CardSerializer,
    AddCardSerializer,
)


class MySubscriptionView(generics.RetrieveAPIView):
    serializer_class = SubscriptionSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_object(self):
        sub, _ = Subscription.objects.get_or_create(
            user=self.request.user,
            defaults={"expires_at": timezone.now() + timedelta(days=free_trial_days())},
        )
        return sub


class CardViewSet(viewsets.ModelViewSet):
    serializer_class = CardSerializer
    permission_classes = [permissions.IsAuthenticated]
    http_method_names = ["get", "delete"]

    def get_queryset(self):
        return Card.objects.filter(user=self.request.user)


class AddCardView(APIView):
    """Karta qo'shish va tasdiqlash uchun 1 sentlik test tranzaksiya."""
    permission_classes = [permissions.IsAuthenticated]
    serializer_class = AddCardSerializer

    def post(self, request):
        serializer = AddCardSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        d = serializer.validated_data

        last4 = d["card_number"][-4:]

        # Boshqa kartalarni default emas qilamiz
        Card.objects.filter(user=request.user).update(is_default=False)

        card = Card.objects.create(
            user=request.user,
            holder_name=d["holder_name"],
            card_last4=last4,
            expiry_month=d["expiry_month"],
            expiry_year=d["expiry_year"],
            card_type=d["card_type"],
            is_default=True,
            token=f"tok_{uuid.uuid4().hex[:24]}",
        )

        # Foydalanuvchidagi has_card va card_last4 ni yangilash
        request.user.has_card = True
        request.user.card_last4 = last4
        request.user.save(update_fields=["has_card", "card_last4"])

        # ESKI: bu yerda haqiqiy to'lovsiz "1$ SUCCESS" tranzaksiya yozilardi — u to'lovlar
        # tarixi va daromad statistikasida soxta yozuv bo'lib chiqardi. Karta tekshiruvi
        # haqiqiy provayder (Payme cards API) ulanmaguncha tranzaksiya yaratilmaydi.

        return Response(CardSerializer(card).data, status=status.HTTP_201_CREATED)


class PaymeCheckoutView(APIView):
    """Obuna to'lovi uchun Payme checkout havolasini yaratish.

    Karta ilovada kiritilmaydi — foydalanuvchi Payme oynasida to'laydi,
    Payme webhook orqali (PerformTransaction) obuna avtomatik uzayadi.
    Narx rolga bog'liq: yo'lovchi 9 999 so'm, haydovchi 49 999 so'm.
    """
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        sub, _ = Subscription.objects.get_or_create(
            user=request.user,
            defaults={"expires_at": timezone.now() + timedelta(days=free_trial_days())},
        )

        from django.conf import settings as dj_settings
        period_days = int(dj_settings.TAXINARX.get("SUBSCRIPTION_PERIOD_DAYS", 30))

        # Promo-kod chegirmasi (bo'lsa) — bir martalik, to'lov o'tgach nollanadi
        base_uzs = subscription_price_uzs(request.user)
        disc = sub.discount_percent or 0

        # Agar 100% chegirma bo'lsa yoki to'lov summasi 0 bo'lsa — to'lovsiz darhol obunani faollashtiramiz!
        if disc >= 100:
            with db_transaction.atomic():
                # Qulf ostida qayta o'qiymiz: ikki marta bosilsa chegirma bir marta ishlatilsin
                sub = Subscription.objects.select_for_update().get(pk=sub.pk)
                if (sub.discount_percent or 0) < 100:
                    return Response(
                        {"detail": "Chegirma allaqachon ishlatilgan."},
                        status=status.HTTP_409_CONFLICT,
                    )
                sub.discount_percent = 0
                sub.extend(days=period_days)  # extend() o'zi save() qiladi
                txn = self._free_txn(request, sub, period_days)
            return Response({
                "order_id": txn.id,
                "amount_uzs": 0,
                "paid": True,
                "checkout_url": "",
                "detail": f"Obuna 100% chegirma bilan avtomatik faollashtirildi!",
            })

        return self._paid_checkout(request, sub, base_uzs, disc)

    @staticmethod
    def _free_txn(request, sub, period_days):
        return Transaction.objects.create(
            user=request.user,
            subscription=sub,
            amount_usd=0,
            amount_uzs=0,
            status=TransactionStatus.SUCCESS,
            description=f"Obuna 100% chegirma bilan faollashtirildi ({period_days} kun)",
        )

    @staticmethod
    def _paid_checkout(request, sub, base_uzs, disc):
        amount_uzs = max(1, int(base_uzs * (100 - disc) / 100))
        desc = "TaxiNarx oylik obuna" + (f" ({disc}% promo chegirma)" if disc else "")

        # Hali to'lanmagan eski checkout bo'lsa — qayta ishlatamiz (dublikat bo'lmasin)
        txn = Transaction.objects.filter(
            user=request.user,
            status=TransactionStatus.PENDING,
            payme_id="",
        ).first()
        if txn:
            txn.amount_uzs = amount_uzs
            txn.description = desc
            txn.subscription = sub
            txn.save(update_fields=["amount_uzs", "description", "subscription"])
        else:
            txn = Transaction.objects.create(
                user=request.user,
                subscription=sub,
                amount_usd=0,
                amount_uzs=amount_uzs,
                status=TransactionStatus.PENDING,
                description=desc,
            )

        return Response({
            "order_id": txn.id,
            "amount_uzs": amount_uzs,
            "paid": False,
            "checkout_url": checkout_url(txn.id, amount_uzs),
        })


class PaymeOrderStatusView(APIView):
    """Mobil ilova to'lov oynasi ochiq turganda holatni so'rab turadi."""
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        order_id = request.query_params.get("order_id")
        try:
            txn = Transaction.objects.get(id=int(order_id), user=request.user)
        except (Transaction.DoesNotExist, TypeError, ValueError):
            return Response({"detail": "Buyurtma topilmadi"}, status=status.HTTP_404_NOT_FOUND)
        return Response({
            "order_id": txn.id,
            "status": txn.status,
            "paid": txn.payme_state == PaymeState.PERFORMED,
        })


class CancelSubscriptionView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        sub = getattr(request.user, "subscription", None)
        if not sub:
            return Response(status=status.HTTP_404_NOT_FOUND)
        sub.auto_renew = False
        sub.status = SubscriptionStatus.CANCELED if sub.expires_at < timezone.now() else sub.status
        sub.save()
        return Response(SubscriptionSerializer(sub).data)


class TransactionListView(generics.ListAPIView):
    serializer_class = TransactionSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        return Transaction.objects.filter(user=self.request.user)


from .models import PromoCode, PromoRedemption
from .serializers import PromoCodeSerializer, PromoRedemptionSerializer


class IsAdminRole(permissions.BasePermission):
    """Faqat admin/staff."""
    def has_permission(self, request, view):
        u = request.user
        return bool(u and u.is_authenticated and (u.is_staff or getattr(u, "role", "") == "admin"))


class PromoCodeAdminViewSet(viewsets.ModelViewSet):
    """Admin: promo-kod yaratish/ko'rish/tahrirlash/o'chirish.

    Oddiy admin faqat o'zi yaratgan promo-kodlarni ko'radi; superadmin — hammasini.
    """
    serializer_class = PromoCodeSerializer
    permission_classes = [IsAdminRole]
    pagination_class = None

    def get_queryset(self):
        qs = PromoCode.objects.all()
        if not self.request.user.is_superuser:
            qs = qs.filter(created_by=self.request.user)
        return qs

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)

    def list(self, request, *args, **kwargs):
        data = self.get_serializer(self.get_queryset(), many=True).data
        return Response({"results": data, "count": len(data)})


class RedeemPromoView(APIView):
    """Yo'lovchi/haydovchi promo-kodni kiritib obunaga bepul kun oladi."""
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        code = (request.data.get("code") or "").strip().upper()
        if not code:
            return Response({"detail": "Promo-kodni kiriting."}, status=status.HTTP_400_BAD_REQUEST)
        if not PromoCode.objects.filter(code=code).exists():
            return Response({"detail": "Bunday promo-kod topilmadi."}, status=status.HTTP_404_NOT_FOUND)

        # Hammasi bitta tranzaksiyada va qulf ostida: tugmani ikki marta bosish
        # (yoki parallel so'rov) kunlarni ikki marta qo'shmasin / limitdan oshmasin.
        try:
            with db_transaction.atomic():
                return self._redeem(request, code)
        except IntegrityError:
            # unique(user, promo) — parallel so'rov allaqachon ishlatib bo'ldi
            return Response(
                {"detail": "Siz bu kodni allaqachon ishlatgansiz."},
                status=status.HTTP_400_BAD_REQUEST,
            )

    def _redeem(self, request, code):
        promo = PromoCode.objects.select_for_update().get(code=code)

        ok, reason = promo.check_usable(request.user)
        if not ok:
            return Response({"detail": reason}, status=status.HTTP_400_BAD_REQUEST)

        Subscription.objects.get_or_create(
            user=request.user,
            defaults={"expires_at": timezone.now() + timedelta(days=free_trial_days())},
        )
        sub = Subscription.objects.select_for_update().get(user=request.user)

        from django.conf import settings as dj_settings
        period_days = int(dj_settings.TAXINARX.get("SUBSCRIPTION_PERIOD_DAYS", 30))

        granted_days = 0
        granted_discount = 0
        is_activated = False
        if promo.reward_type == "discount" and promo.discount_percent >= 100:
            # 100% chegirma = 1 oy (davr) BEPUL — to'lovsiz darhol obuna faollashtiriladi
            sub.extend(days=period_days)
            sub.discount_percent = 0
            sub.save(update_fields=["discount_percent"])
            granted_days = period_days
            is_activated = True
            detail = f"Tabriklaymiz! 100% chegirmali promo-kod orqali {period_days} kunlik obuna avtomatik faollashtirildi!"
            Transaction.objects.create(
                user=request.user,
                subscription=sub,
                amount_usd=0,
                amount_uzs=0,
                status=TransactionStatus.SUCCESS,
                description=f"Promo-kod ({promo.code}): 100% chegirma bilan obuna faollashtirildi ({period_days} kun)",
            )
        elif promo.reward_type == "discount":
            # Qisman chegirma — keyingi obuna to'loviga bir marta qo'llanadi
            sub.discount_percent = min(100, promo.discount_percent)
            sub.save(update_fields=["discount_percent"])
            granted_discount = promo.discount_percent
            detail = f"Chegirma faollashtirildi! Keyingi obuna to'lovida {promo.discount_percent}% chegirma qo'llanadi."
        else:
            # Bepul kunlar (masalan 30 = 1 oy tekin, 7 kun, va h.k.)
            sub.extend(days=promo.free_days)
            granted_days = promo.free_days
            is_activated = True
            detail = f"Tabriklaymiz! Promo-kod orqali {promo.free_days} kunlik obuna avtomatik faollashtirildi!"
            Transaction.objects.create(
                user=request.user,
                subscription=sub,
                amount_usd=0,
                amount_uzs=0,
                status=TransactionStatus.SUCCESS,
                description=f"Promo-kod ({promo.code}): {promo.free_days} kun bepul obuna",
            )

        redemption = PromoRedemption.objects.create(
            user=request.user, promo=promo, status="applied",
            free_days_granted=granted_days,
            discount_percent_granted=granted_discount,
        )
        PromoCode.objects.filter(pk=promo.pk).update(used_count=F("used_count") + 1)

        return Response({
            "detail": detail,
            "activated": is_activated,
            "redemption": PromoRedemptionSerializer(redemption).data,
            "subscription": SubscriptionSerializer(sub).data,
        })


class MyPromoRedemptionsView(generics.ListAPIView):
    """Foydalanuvchining ishlatgan promo-kodlari (status bilan)."""
    serializer_class = PromoRedemptionSerializer
    permission_classes = [permissions.IsAuthenticated]
    pagination_class = None

    def list(self, request, *args, **kwargs):
        qs = PromoRedemption.objects.filter(user=request.user).select_related("promo")
        data = self.get_serializer(qs, many=True).data
        return Response({"results": data, "count": len(data)})
