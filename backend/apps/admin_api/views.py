from rest_framework import generics, status
from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework.pagination import PageNumberPagination
from django.contrib.auth import get_user_model
from django.db.models import Sum, Count, Q
from django.utils import timezone
from datetime import timedelta
import re

from apps.billing.models import Transaction, Subscription, Card, BillingSetting
from apps.taxi.models import PriceEstimate, DriverPanelSettings, Province, SiteSetting
from apps.taxi.provinces import closed_message
from apps.taxi import demand as taxi_demand
from apps.users import notifications as notif_utils
from apps.users.models import NotificationKind, NotificationBatch, Notification

from .permissions import IsAdminRole, IsSuperAdmin
from .serializers import (
    AdminUserListSerializer,
    AdminUserDetailSerializer,
    AdminTransactionSerializer,
    AdminAccountSerializer,
    AdminUserCreateSerializer,
)

User = get_user_model()


class StandardPagination(PageNumberPagination):
    page_size = 10
    page_size_query_param = "page_size"
    max_page_size = 100


class DashboardView(APIView):
    """Bosh statistika — daromad, foydalanuvchilar, so'rovlar."""
    permission_classes = [IsAdminRole]

    def get(self, request):
        now = timezone.now()
        d7 = now - timedelta(days=7)
        d30 = now - timedelta(days=30)
        d1 = now - timedelta(days=1)

        users_total = User.objects.count()
        passengers = User.objects.filter(role="passenger").count()
        drivers = User.objects.filter(role="driver").count()
        users_new_7 = User.objects.filter(date_joined__gte=d7).count()
        users_new_30 = User.objects.filter(date_joined__gte=d30).count()
        never_logged_in = User.objects.filter(last_login__isnull=True, role__in=["passenger", "driver"]).count()
        profile_incomplete = User.objects.filter(profile_completed=False, role__in=["passenger", "driver"]).count()
        # "Faol foydalanuvchilar" = platformadan haqiqatda foydalanganlar.
        # last_seen har request'da yangilanadi (middleware), last_login esa faqat
        # tizimga kirish paytida — shuning uchun aktivlik last_seen bo'yicha sanaladi.
        real_users = User.objects.filter(role__in=["passenger", "driver"])
        active_today = real_users.filter(last_seen__gte=d1).count()
        active_7d = real_users.filter(last_seen__gte=d7).count()
        active_30d = real_users.filter(last_seen__gte=d30).count()
        active_subs = Subscription.objects.filter(status="active").count()
        trial_subs = Subscription.objects.filter(status="trial").count()

        # Daromad
        all_success = Transaction.objects.filter(status="success")
        rev_total_uzs = all_success.aggregate(s=Sum("amount_uzs"))["s"] or 0
        rev_7_uzs = all_success.filter(created_at__gte=d7).aggregate(s=Sum("amount_uzs"))["s"] or 0
        rev_30_uzs = all_success.filter(created_at__gte=d30).aggregate(s=Sum("amount_uzs"))["s"] or 0
        rev_today_uzs = all_success.filter(created_at__gte=d1).aggregate(s=Sum("amount_uzs"))["s"] or 0
        rev_total_usd = float(all_success.aggregate(s=Sum("amount_usd"))["s"] or 0)

        # Tranzaksiya statistikasi
        txn_stats = {
            "total": Transaction.objects.count(),
            "success": Transaction.objects.filter(status="success").count(),
            "failed": Transaction.objects.filter(status="failed").count(),
            "pending": Transaction.objects.filter(status="pending").count(),
            "refunded": Transaction.objects.filter(status="refunded").count(),
        }

        # So'rovlar
        estimates_total = PriceEstimate.objects.count()
        estimates_7 = PriceEstimate.objects.filter(created_at__gte=d7).count()
        estimates_30 = PriceEstimate.objects.filter(created_at__gte=d30).count()

        # Kunlik daromad (oxirgi 30 kun)
        daily_revenue = []
        for i in range(30):
            day_start = (now - timedelta(days=29 - i)).replace(hour=0, minute=0, second=0, microsecond=0)
            day_end = day_start + timedelta(days=1)
            day_rev = all_success.filter(
                created_at__gte=day_start, created_at__lt=day_end
            ).aggregate(s=Sum("amount_uzs"))["s"] or 0
            day_users = User.objects.filter(
                date_joined__gte=day_start, date_joined__lt=day_end
            ).count()
            daily_revenue.append({
                "date": day_start.date().isoformat(),
                "revenue_uzs": int(day_rev),
                "new_users": day_users,
            })

        return Response({
            "users": {
                "total": users_total,
                "passengers": passengers,
                "drivers": drivers,
                "new_7d": users_new_7,
                "new_30d": users_new_30,
                "never_logged_in": never_logged_in,
                "profile_incomplete": profile_incomplete,
                "active_today": active_today,
                "active_7d": active_7d,
                "active_30d": active_30d,
            },
            "subscriptions": {
                "active": active_subs,
                "trial": trial_subs,
            },
            "revenue": {
                "total_uzs": int(rev_total_uzs),
                "total_usd": rev_total_usd,
                "today_uzs": int(rev_today_uzs),
                "last_7d_uzs": int(rev_7_uzs),
                "last_30d_uzs": int(rev_30_uzs),
            },
            "transactions": txn_stats,
            "estimates": {
                "total": estimates_total,
                "last_7d": estimates_7,
                "last_30d": estimates_30,
            },
            "daily_chart": daily_revenue,
        })


class UserListView(generics.ListAPIView):
    """Yo'lovchilar yoki haydovchilar ro'yxati — filter va pagination bilan.

    Filterlar:
      - role: passenger|driver|admin
      - completed: true|false (profile_completed)
      - inactive_days: int (last_seen N kun oldin yoki yo'q)
      - q: qidiruv (phone, name)
      - sort: date_joined | last_seen | total_seconds_active
    """
    serializer_class = AdminUserListSerializer
    permission_classes = [IsAdminRole]
    pagination_class = StandardPagination

    def get_queryset(self):
        qs = User.objects.select_related("subscription").prefetch_related("transactions")
        params = self.request.query_params

        role = params.get("role")
        if role in ("passenger", "driver", "admin"):
            qs = qs.filter(role=role)
        else:
            qs = qs.exclude(role="admin")

        completed = params.get("completed")
        if completed == "true":
            qs = qs.filter(profile_completed=True)
        elif completed == "false":
            qs = qs.filter(profile_completed=False)

        inactive_days = params.get("inactive_days")
        if inactive_days:
            try:
                d = int(inactive_days)
                cutoff = timezone.now() - timedelta(days=d)
                qs = qs.filter(Q(last_seen__lt=cutoff) | Q(last_seen__isnull=True))
            except ValueError:
                pass

        never_logged_in = params.get("never_logged_in")
        if never_logged_in == "true":
            qs = qs.filter(last_login__isnull=True)

        search = params.get("q")
        if search:
            qs = qs.filter(
                Q(phone__icontains=search) |
                Q(first_name__icontains=search) |
                Q(last_name__icontains=search)
            )

        sort = params.get("sort", "-date_joined")
        allowed_sort = {"-date_joined", "date_joined", "-last_seen", "last_seen",
                        "-total_seconds_active", "total_seconds_active"}
        if sort in allowed_sort:
            qs = qs.order_by(sort)
        else:
            qs = qs.order_by("-date_joined")

        return qs


class UserDetailView(generics.RetrieveUpdateAPIView):
    """Bitta foydalanuvchining barcha ma'lumotlari (PATCH: demand_access, is_active)."""
    serializer_class = AdminUserDetailSerializer
    permission_classes = [IsAdminRole]
    http_method_names = ["get", "patch", "head", "options"]

    def get_queryset(self):
        return User.objects.select_related("subscription").prefetch_related("cards", "transactions")


class DriverPanelSettingsView(APIView):
    """Haydovchi paneli global sozlamasi — talab ma'lumotini yoqish/o'chirish."""
    permission_classes = [IsAdminRole]

    def get(self, request):
        s = DriverPanelSettings.get_solo()
        return Response({"demand_enabled": s.demand_enabled, "updated_at": s.updated_at})

    def patch(self, request):
        s = DriverPanelSettings.get_solo()
        val = request.data.get("demand_enabled")
        if val is not None:
            s.demand_enabled = bool(val)
            s.save(update_fields=["demand_enabled", "updated_at"])
        return Response({"demand_enabled": s.demand_enabled, "updated_at": s.updated_at})


class AdminDemandView(APIView):
    """Admin uchun talab statistikasi — "Qayerda yo'lovchi ko'p"."""
    permission_classes = [IsAdminRole]

    def get(self, request):
        return Response({
            "window": taxi_demand.WINDOW_LABEL,
            "totals": taxi_demand.system_totals(),
            "regions": taxi_demand.build_overview(),
        })


class SendNotificationView(APIView):
    """Admin xabar yuboradi — hammaga (broadcast) yoki bitta foydalanuvchiga.

    Body: { title, body, kind?, sms?, target: "all"|"passengers"|"drivers"|"user", user_id? }
    """
    permission_classes = [IsAdminRole]

    def post(self, request):
        title = (request.data.get("title") or "").strip()
        preview = (request.data.get("preview") or "").strip()
        body = (request.data.get("body") or "").strip()
        kind = request.data.get("kind") or NotificationKind.ADMIN
        sms = bool(request.data.get("sms"))
        target = request.data.get("target") or "all"
        user_id = request.data.get("user_id")

        if not title:
            return Response({"detail": "Sarlavha kiriting"}, status=status.HTTP_400_BAD_REQUEST)

        batch = NotificationBatch.objects.create(
            title=title, preview=preview, body=body, kind=kind, target=target, sms=sms, created_by=request.user,
        )

        if target == "user":
            if not user_id:
                batch.delete()
                return Response({"detail": "Foydalanuvchi tanlang"}, status=status.HTTP_400_BAD_REQUEST)
            try:
                u = User.objects.get(id=user_id)
            except User.DoesNotExist:
                batch.delete()
                return Response({"detail": "Foydalanuvchi topilmadi"}, status=status.HTTP_404_NOT_FOUND)
            notif_utils.notify(u, title=title, preview=preview, body=body, kind=kind, sms=sms, batch=batch)
            count = 1
        else:
            roles = None
            if target == "passengers":
                roles = ["passenger"]
            elif target == "drivers":
                roles = ["driver"]
            count = notif_utils.broadcast(title=title, preview=preview, body=body, kind=kind, roles=roles, sms=sms, batch=batch)

        batch.total = count
        batch.save(update_fields=["total"])
        return Response({"detail": f"{count} ta foydalanuvchiga yuborildi", "count": count})


class NotificationBatchDeleteView(APIView):
    """Admin yuborilgan xabar partiyasini (va unga tegishli bildirishnomalarni) o'chiradi."""
    permission_classes = [IsAdminRole]

    def delete(self, request, pk):
        qs = NotificationBatch.objects.all()
        # Oddiy admin faqat o'zi yuborgan xabarni o'chira oladi
        if not request.user.is_superuser:
            qs = qs.filter(created_by=request.user)
        try:
            b = qs.get(id=pk)
        except NotificationBatch.DoesNotExist:
            return Response({"detail": "Topilmadi"}, status=status.HTTP_404_NOT_FOUND)
        Notification.objects.filter(batch=b).delete()
        b.delete()
        return Response({"detail": "O'chirildi"})


class NotificationBatchListView(APIView):
    """Admin yuborgan xabarlar tarixi — har biri uchun: nechtaga yuborildi, nechta o'qildi."""
    permission_classes = [IsAdminRole]

    def get(self, request):
        out = []
        batches = NotificationBatch.objects.all()
        # Oddiy admin faqat o'zi yuborgan xabarlarni ko'radi; superadmin — hammasini.
        if not request.user.is_superuser:
            batches = batches.filter(created_by=request.user)
        for b in batches[:50]:
            read = Notification.objects.filter(batch=b, is_read=True).count()
            out.append({
                "id": b.id,
                "title": b.title,
                "preview": b.preview,
                "body": b.body,
                "kind": b.kind,
                "target": b.target,
                "sms": b.sms,
                "total": b.total,
                "read": read,
                "unread": max(0, b.total - read),
                "created_at": b.created_at.isoformat(),
            })
        return Response({"results": out})


class TransactionListView(generics.ListAPIView):
    """Barcha tranzaksiyalar — filterlash bilan."""
    serializer_class = AdminTransactionSerializer
    permission_classes = [IsAdminRole]
    pagination_class = StandardPagination

    def get_queryset(self):
        qs = Transaction.objects.select_related("user").all()
        status = self.request.query_params.get("status")
        if status in ("success", "failed", "pending", "refunded"):
            qs = qs.filter(status=status)
        user_id = self.request.query_params.get("user")
        if user_id:
            qs = qs.filter(user_id=user_id)
        search = self.request.query_params.get("q")
        if search:
            qs = qs.filter(
                Q(user__phone__icontains=search) |
                Q(external_id__icontains=search) |
                Q(card_last4__icontains=search) |
                Q(description__icontains=search)
            )
        return qs.order_by("-created_at")


class AdminAccountsView(generics.ListCreateAPIView):
    """Superadmin: admin akkauntlarni ko'rish va yangisini yaratish.

    GET  — superadmin yaratgan barcha adminlar ro'yxati.
    POST — yangi admin yaratish ({phone, password, first_name?, last_name?}).
    """
    serializer_class = AdminAccountSerializer
    permission_classes = [IsSuperAdmin]
    pagination_class = None

    def get_queryset(self):
        # Oddiy admin akkauntlar (superuser emas), eng yangisi tepada.
        return User.objects.filter(role="admin", is_superuser=False).order_by("-date_joined")

    def list(self, request, *args, **kwargs):
        data = self.get_serializer(self.get_queryset(), many=True).data
        return Response({"results": data, "count": len(data)})


class AdminAccountDetailView(generics.RetrieveUpdateDestroyAPIView):
    """Superadmin: bitta adminni tahrirlash (faollik) yoki o'chirish."""
    serializer_class = AdminAccountSerializer
    permission_classes = [IsSuperAdmin]
    http_method_names = ["get", "patch", "delete", "head", "options"]

    def get_queryset(self):
        return User.objects.filter(role="admin", is_superuser=False)


class GlobalSearchHistoryView(APIView):
    """Superadmin: barcha yo'lovchi/haydovchilarning oxirgi qidiruvlari (qayerdan → qayerga).

    Eng yangisi tepada. Standart 20 ta (web admin: 2 tasi ko'rinadi, qolgani ochiladi).
    """
    permission_classes = [IsSuperAdmin]

    def get(self, request):
        from apps.taxi.models import SearchHistory

        try:
            limit = max(1, min(int(request.query_params.get("limit", 20)), 200))
        except ValueError:
            limit = 20

        qs = SearchHistory.objects.select_related("user").order_by("-created_at")
        role = request.query_params.get("role")
        if role in ("passenger", "driver"):
            qs = qs.filter(user__role=role)

        items = [
            {
                "id": h.id,
                "kind": h.kind,
                "user": {
                    "id": h.user_id,
                    "name": h.user.full_name,
                    "phone": h.user.phone,
                    "role": h.user.role,
                },
                "start": {"lat": h.start_lat, "lng": h.start_lng, "address": h.start_address},
                "end": (
                    {"lat": h.end_lat, "lng": h.end_lng, "address": h.end_address}
                    if h.end_lat is not None else None
                ),
                "stops": h.stops,
                "distance_km": h.distance_km,
                "duration_min": h.duration_min,
                "min_price_uzs": h.min_price_uzs,
                "max_price_uzs": h.max_price_uzs,
                "created_at": h.created_at,
            }
            for h in qs[:limit]
        ]
        return Response({"count": qs.count(), "results": items})


class UserSearchHistoryView(APIView):
    """Foydalanuvchining qidiruv tarixi (eng yangisi tepada) + qurilma sessiyalari."""
    permission_classes = [IsAdminRole]

    def get(self, request, pk):
        from apps.taxi.models import SearchHistory
        from apps.users.models import DeviceSession

        try:
            limit = max(1, min(int(request.query_params.get("limit", 200)), 1000))
        except ValueError:
            limit = 200
        qs = SearchHistory.objects.filter(user_id=pk).order_by("-created_at")
        items = [
            {
                "id": h.id,
                "kind": h.kind,
                "start": {"lat": h.start_lat, "lng": h.start_lng, "address": h.start_address},
                "end": (
                    {"lat": h.end_lat, "lng": h.end_lng, "address": h.end_address}
                    if h.end_lat is not None else None
                ),
                "stops": h.stops,
                "distance_km": h.distance_km,
                "duration_min": h.duration_min,
                "min_price_uzs": h.min_price_uzs,
                "max_price_uzs": h.max_price_uzs,
                "route_coords": h.route_coords,
                "created_at": h.created_at,
            }
            for h in qs[:limit]
        ]
        sessions = [
            {
                "device_name": s.device_name or "Noma'lum qurilma",
                "ip_address": s.ip_address,
                "created_at": s.created_at,
                "last_seen": s.last_seen,
                "active": s.revoked_at is None,
                "revoke_reason": s.revoke_reason,
            }
            for s in DeviceSession.objects.filter(user_id=pk).order_by("-created_at")[:10]
        ]
        return Response({"count": qs.count(), "results": items, "sessions": sessions})


class GrantSubscriptionView(APIView):
    """Foydalanuvchiga tekin obuna berish (admin).

    GET  — shu foydalanuvchiga berilgan tekin obunalar tarixi.
    POST — {"days": 30, "reason": "...", "notify": true}: obuna muddati uzaytiriladi
           (hozirgi muddat tugamagan bo'lsa, ustiga qo'shiladi). To'lov yozilmaydi.
    """
    permission_classes = [IsAdminRole]
    MAX_DAYS = 730

    @staticmethod
    def _grant_json(g):
        return {
            "id": g.id,
            "days": g.days,
            "reason": g.reason,
            "granted_by": g.granted_by.full_name or g.granted_by.phone if g.granted_by_id else None,
            "expires_before": g.expires_before,
            "expires_after": g.expires_after,
            "notified": g.notified,
            "created_at": g.created_at,
        }

    def get(self, request, pk):
        from apps.billing.models import SubscriptionGrant
        user = generics.get_object_or_404(User, pk=pk)
        grants = SubscriptionGrant.objects.filter(user=user).select_related("granted_by")
        return Response({"results": [self._grant_json(g) for g in grants]})

    def post(self, request, pk):
        from django.db import transaction as db_transaction
        from apps.billing.models import SubscriptionGrant, SubscriptionStatus
        from .serializers import AdminSubscriptionSerializer

        user = generics.get_object_or_404(User, pk=pk)
        if user.role == "admin" or user.is_superuser:
            return Response({"detail": "Adminlarga obuna kerak emas"}, status=400)
        try:
            days = int(request.data.get("days"))
        except (TypeError, ValueError):
            days = 0
        if not 1 <= days <= self.MAX_DAYS:
            return Response({"detail": f"Kun soni 1 dan {self.MAX_DAYS} gacha bo'lishi kerak"},
                            status=400)
        reason = str(request.data.get("reason") or "").strip()[:255]
        notify_user = bool(request.data.get("notify", True))

        now = timezone.now()
        with db_transaction.atomic():
            sub = Subscription.objects.select_for_update().filter(user=user).first()
            if sub is None:
                sub = Subscription.objects.create(user=user, expires_at=now)
            before = sub.expires_at
            # Muddati tugamagan bo'lsa — ustiga qo'shiladi, tugagan bo'lsa — bugundan
            sub.expires_at = max(sub.expires_at, now) + timedelta(days=days)
            sub.next_charge_at = sub.expires_at
            sub.status = SubscriptionStatus.ACTIVE
            sub.save(update_fields=["expires_at", "next_charge_at", "status"])
            grant = SubscriptionGrant.objects.create(
                user=user, days=days, reason=reason, granted_by=request.user,
                expires_before=before, expires_after=sub.expires_at,
            )

        if notify_user:
            try:
                notif_utils.notify(
                    user,
                    title="Sizga tekin obuna berildi 🎁",
                    preview=f"{days} kunlik obuna — bizdan sovg'a",
                    body=(f"TaxiScan jamoasi sizga {days} kunlik tekin obuna berdi. "
                          f"Obunangiz {timezone.localtime(sub.expires_at):%d.%m.%Y} gacha faol. "
                          "Bizni tanlaganingiz uchun rahmat!"),
                    kind=NotificationKind.INFO,
                )
                grant.notified = True
                grant.save(update_fields=["notified"])
            except Exception:  # xabar ketmasa ham obuna berilgan bo'lib qoladi
                pass

        sub.refresh_from_db()
        return Response({
            "subscription": AdminSubscriptionSerializer(sub).data,
            "grant": self._grant_json(grant),
        }, status=201)


def _province_json(p):
    return {"slug": p.slug, "name": p.name, "is_open": p.is_open,
            "closed_message": closed_message(p.name), "updated_at": p.updated_at}


class ProvinceListView(APIView):
    """Viloyatlar ro'yxati — qaysilarida TaxiScan ishlaydi (ochiq/yopiq)."""
    permission_classes = [IsAdminRole]

    def get(self, request):
        return Response({"results": [_province_json(p) for p in Province.objects.all()]})


class ProvinceDetailView(APIView):
    """PATCH {"is_open": bool} — viloyatni yopish/ochish."""
    permission_classes = [IsAdminRole]

    def patch(self, request, slug):
        p = Province.objects.filter(slug=slug).first()
        if not p:
            return Response({"detail": "Viloyat topilmadi"}, status=status.HTTP_404_NOT_FOUND)
        val = request.data.get("is_open")
        if not isinstance(val, bool):
            return Response({"detail": "is_open (true/false) kerak"}, status=status.HTTP_400_BAD_REQUEST)
        p.is_open = val
        p.save(update_fields=["is_open", "updated_at"])
        return Response(_province_json(p))


_VERSION_RX = re.compile(r"^\d+(\.\d+){0,3}$")


def _app_version_json(s):
    return {
        "android_min_version": s.android_min_version,
        "ios_min_version": s.ios_min_version,
        "update_message": s.update_message,
        "updated_at": s.updated_at,
    }


class AppVersionSettingsView(APIView):
    """Mobil ilovaning majburiy yangilanishi (SiteSetting'dagi maydonlar).

    GET   — joriy minimal versiyalar.
    PATCH {"android_min_version": "2.1.1", "ios_min_version": "", "update_message": "..."}
    Ilova versiyasi minimaldan past bo'lsa, ilovada "Yangilash" oynasi chiqadi
    (Play Market'ga olib boradi). Bo'sh qiymat — tekshiruv o'chadi.
    """
    permission_classes = [IsAdminRole]

    def get(self, request):
        return Response(_app_version_json(SiteSetting.get_solo()))

    def patch(self, request):
        s = SiteSetting.get_solo()
        fields = []
        for key in ("android_min_version", "ios_min_version"):
            if key in request.data:
                val = str(request.data.get(key) or "").strip()
                if val and not _VERSION_RX.match(val):
                    return Response({"detail": "Versiya 2.1.1 ko'rinishida bo'lsin"},
                                    status=status.HTTP_400_BAD_REQUEST)
                setattr(s, key, val)
                fields.append(key)
        if "update_message" in request.data:
            msg = str(request.data.get("update_message") or "").strip()
            if len(msg) > 300:
                return Response({"detail": "Matn 300 belgidan oshmasin"},
                                status=status.HTTP_400_BAD_REQUEST)
            s.update_message = msg
            fields.append("update_message")
        if fields:
            s.save(update_fields=fields + ["updated_at"])
        return Response(_app_version_json(s))


TRIAL_DAYS_MAX = 365


def _trial_json(s):
    return {
        "free_trial_days": s.free_trial_days,
        "trial_users": Subscription.objects.filter(status="trial").count(),
        "updated_at": s.updated_at,
    }


class TrialSettingsView(APIView):
    """Yangi foydalanuvchilarga beriladigan tekin sinov muddati.

    GET   — joriy kunlar soni.
    PATCH {"free_trial_days": 7} — faqat shundan keyin ro'yxatdan o'tganlarga ta'sir qiladi.
    """
    permission_classes = [IsAdminRole]

    def get(self, request):
        return Response(_trial_json(BillingSetting.get_solo()))

    def patch(self, request):
        raw = request.data.get("free_trial_days")
        try:
            days = int(raw)
        except (TypeError, ValueError):
            days = -1
        if isinstance(raw, bool) or not 0 <= days <= TRIAL_DAYS_MAX:
            return Response({"detail": f"Kunlar soni 0 dan {TRIAL_DAYS_MAX} gacha butun son bo'lsin"},
                            status=status.HTTP_400_BAD_REQUEST)
        s = BillingSetting.get_solo()
        s.free_trial_days = days
        s.save(update_fields=["free_trial_days", "updated_at"])
        return Response(_trial_json(s))


class AdminUserCreateView(generics.CreateAPIView):
    """Admin yo'lovchi/haydovchini o'zi ro'yxatdan o'tkazadi.

    POST {"phone": "+998901234567", "password": "...", "first_name": "", "last_name": "",
          "role": "passenger"|"driver", "city": "Tashkent"}
    Telegram orqali telefon tasdiqlash SO'RALMAYDI (ilovadagi ro'yxatdan o'tishdan farqi).
    Foydalanuvchi shu telefon va parol bilan ilovaga kiradi.
    """
    serializer_class = AdminUserCreateSerializer
    permission_classes = [IsAdminRole]


LIVE_MEMORY_MAX = 3600


def _live_price_json(s):
    return {
        "live_price_memory_seconds": s.live_price_memory_seconds,
        "max_seconds": LIVE_MEMORY_MAX,
        "updated_at": s.updated_at,
    }


class LivePriceSettingsView(APIView):
    """Yandex/WB/Uklon real narxini (telefondan) qancha eslab qolish.

    GET   — joriy qiymat.
    PATCH {"live_price_memory_seconds": 0} — foydalanuvchi narxni QAYTA so'raganda
    shundan eski narx qaytarilmaydi, telefonga yangi so'rov yuboriladi
    (0 = har yangi so'rovda yangi narx). Ekran ochiq turganda (ilova har 15 s
    so'raydi) narx shu qidiruv davomida yangilanib turadi.
    """
    permission_classes = [IsAdminRole]

    def get(self, request):
        return Response(_live_price_json(SiteSetting.get_solo()))

    def patch(self, request):
        raw = request.data.get("live_price_memory_seconds")
        try:
            secs = int(raw)
        except (TypeError, ValueError):
            secs = -1
        if isinstance(raw, bool) or not 0 <= secs <= LIVE_MEMORY_MAX:
            return Response(
                {"detail": f"Soniya 0 dan {LIVE_MEMORY_MAX} gacha butun son bo'lsin"},
                status=status.HTTP_400_BAD_REQUEST)
        s = SiteSetting.get_solo()
        s.live_price_memory_seconds = secs
        s.save(update_fields=["live_price_memory_seconds", "updated_at"])
        return Response(_live_price_json(s))
