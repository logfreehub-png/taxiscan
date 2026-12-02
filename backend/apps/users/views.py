import re
import secrets

from rest_framework import generics, permissions, status
from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework_simplejwt.views import TokenObtainPairView
from rest_framework_simplejwt.tokens import RefreshToken
from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.mail import send_mail
from django.conf import settings
from django.utils import timezone

from rest_framework.parsers import MultiPartParser, FormParser, JSONParser
from .serializers import (
    RegisterSerializer,
    PhoneTokenObtainPairSerializer,
    UserSerializer,
    ProfileCompletionSerializer,
    ChangePasswordSerializer,
    NotificationSerializer,
)
from .models import Notification, PhoneVerification, PhoneVerificationPurpose, DeviceSession
from .authentication import (
    issue_tokens, active_other_session, revoke_sessions, is_single_device_exempt,
)
from . import reminders as reminder_utils

User = get_user_model()


# ---------- Brute-force himoyasi ----------
# Bitta telefon/foydalanuvchi uchun noto'g'ri urinishlar sanaladi (IP'dan qat'i nazar).
MAX_FAILED_ATTEMPTS = 5
ATTEMPT_WINDOW_SECONDS = 15 * 60
# Ro'yxatdan o'tish: Telegram'da tasdiqlangandan keyin shu vaqt ichida yakunlanishi kerak
REGISTER_VERIFY_WINDOW = timezone.timedelta(minutes=30)


def _new_code() -> str:
    """Kriptografik xavfsiz 6 xonali kod."""
    return f"{secrets.randbelow(900000) + 100000}"


def _digits(phone) -> str:
    return re.sub(r"\D", "", str(phone or ""))


def _attempt_key(kind: str, ident) -> str:
    return f"failed:{kind}:{ident}"


def _is_locked(kind: str, ident) -> bool:
    return (cache.get(_attempt_key(kind, ident)) or 0) >= MAX_FAILED_ATTEMPTS


def _register_failure(kind: str, ident) -> None:
    key = _attempt_key(kind, ident)
    if cache.add(key, 1, ATTEMPT_WINDOW_SECONDS):
        return
    try:
        cache.incr(key)
    except ValueError:  # kalit shu orada muddati tugadi
        cache.set(key, 1, ATTEMPT_WINDOW_SECONDS)


def _reset_failures(kind: str, ident) -> None:
    cache.delete(_attempt_key(kind, ident))


def _locked_response():
    return Response(
        {"detail": "Juda ko'p noto'g'ri urinish. 15 daqiqadan keyin qayta urinib ko'ring."},
        status=status.HTTP_429_TOO_MANY_REQUESTS,
    )


def _pv_by_session(session_id, **filters):
    """session_id bo'yicha PhoneVerification (noto'g'ri UUID formatida 500 emas, None)."""
    if not session_id:
        return None
    try:
        return PhoneVerification.objects.filter(session_id=session_id, **filters).first()
    except Exception:  # ValidationError: UUID emas
        return None


def _expose_debug_code() -> bool:
    """Kodni javobda qaytarish faqat lokal sinov uchun (EXPOSE_DEBUG_CODES=True + DEBUG)."""
    return bool(getattr(settings, "EXPOSE_DEBUG_CODES", False))


class NotificationListView(generics.ListAPIView):
    """Foydalanuvchining bildirishnomalari. So'rovda eslatmalar yangilanadi."""
    serializer_class = NotificationSerializer
    permission_classes = [permissions.IsAuthenticated]
    pagination_class = None  # oddiy massiv qaytaramiz (sahifalashsiz)

    def get_queryset(self):
        # Har so'rovda foydalanuvchiga tegishli dinamik eslatmalarni (obuna tugashi) tekshiramiz
        try:
            reminder_utils.ensure_subscription_reminders(self.request.user)
        except Exception:
            pass
        return Notification.objects.filter(user=self.request.user)[:50]


class NotificationUnreadCountView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        try:
            reminder_utils.ensure_subscription_reminders(request.user)
        except Exception:
            pass
        count = Notification.objects.filter(user=request.user, is_read=False).count()
        return Response({"unread": count})


class NotificationMarkReadView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        ids = request.data.get("ids")
        qs = Notification.objects.filter(user=request.user, is_read=False)
        if ids:
            qs = qs.filter(id__in=ids)
        updated = qs.update(is_read=True)
        return Response({"marked": updated})


class PushTokenView(APIView):
    """Mobil ilova Expo push tokenini saqlaydi (telefon bildirishnomasi uchun)."""
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        token = (request.data.get("token") or "").strip()
        if not token:
            return Response({"detail": "Token kerak"}, status=status.HTTP_400_BAD_REQUEST)
        if request.user.expo_push_token != token:
            request.user.expo_push_token = token
            request.user.save(update_fields=["expo_push_token"])
        # Bitta telefon — bitta egasi: shu telefonda oldin kirgan boshqa akkauntlardan
        # token olib tashlanadi (aks holda ularning push xabarlari ham shu telefonga kelardi)
        User.objects.filter(expo_push_token=token).exclude(pk=request.user.pk).update(expo_push_token="")
        return Response({"detail": "Saqlandi"})


class ChangePasswordView(generics.GenericAPIView):
    """Joriy parolni tekshirib, yangi parolni o'rnatadi."""
    serializer_class = ChangePasswordSerializer
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response({"detail": "Parol muvaffaqiyatli o'zgartirildi"}, status=status.HTTP_200_OK)


def _pwreset_key(user_id):
    return f"pwreset:{user_id}"


def _mask_email(email):
    name, _, domain = email.partition("@")
    if not domain:
        return email
    return f"{name[:2]}***@{domain}"


def _mask_phone(phone):
    return f"{phone[:5]}****{phone[-2:]}" if len(phone) > 7 else phone


class PasswordResetRequestView(APIView):
    """Parolni o'zgartirish uchun email yoki telefon raqamiga tasdiqlash kodi yuboradi.

    Kod 10 daqiqa amal qiladi. Email mavjud bo'lsa email orqali, aks holda telefon
    orqali yuboriladi (telefon uchun SMS-provayder ulanishi kerak).
    """
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        user = request.user
        code = _new_code()
        cache.set(_pwreset_key(user.id), code, timeout=600)

        if user.email:
            channel, sent_to = "email", _mask_email(user.email)
            try:
                send_mail(
                    subject="TaxiNarx — parolni o'zgartirish kodi",
                    message=f"Sizning tasdiqlash kodingiz: {code}\nKod 10 daqiqa amal qiladi.",
                    from_email=getattr(settings, "DEFAULT_FROM_EMAIL", "noreply@taxinarx.uz"),
                    recipient_list=[user.email],
                    fail_silently=True,
                )
            except Exception:
                pass
        else:
            channel, sent_to = "phone", _mask_phone(user.phone)
            # SMS-provayder ulanmagan — kodni konsolga yozamiz (dev)
            print(f"[PWRESET] {user.phone} uchun kod: {code}")

        resp = {"detail": "Tasdiqlash kodi yuborildi", "channel": channel, "sent_to": sent_to}
        # Faqat lokal sinovda kodni qaytaramiz
        if _expose_debug_code():
            resp["debug_code"] = code
        return Response(resp)


class PasswordResetConfirmView(APIView):
    """Yuborilgan kodni tekshirib, yangi parolni o'rnatadi."""
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        user = request.user
        code = str(request.data.get("code", "")).strip()
        new_password = request.data.get("new_password", "")
        new_password2 = request.data.get("new_password2", "")

        if _is_locked("pwreset", user.id):
            return _locked_response()
        saved = cache.get(_pwreset_key(user.id))
        if not saved:
            return Response({"detail": "Kod muddati tugagan. Qaytadan so'rang."}, status=status.HTTP_400_BAD_REQUEST)
        if not secrets.compare_digest(code, saved):
            _register_failure("pwreset", user.id)
            return Response({"code": "Kod noto'g'ri"}, status=status.HTTP_400_BAD_REQUEST)
        _reset_failures("pwreset", user.id)
        if len(new_password) < 6:
            return Response({"new_password": "Parol kamida 6 ta belgidan iborat bo'lsin"}, status=status.HTTP_400_BAD_REQUEST)
        if new_password != new_password2:
            return Response({"new_password2": "Parollar mos kelmaydi"}, status=status.HTTP_400_BAD_REQUEST)

        user.set_password(new_password)
        user.save(update_fields=["password"])
        cache.delete(_pwreset_key(user.id))
        return Response({"detail": "Parol muvaffaqiyatli o'zgartirildi"})


def _normalize_phone(raw):
    """Kiritilgan telefon raqamni bazadagi formatga yaqinlashtiradi (+998XXXXXXXXX)."""
    if not raw:
        return ""
    raw = str(raw).strip()
    has_plus = raw.startswith("+")
    digits = "".join(ch for ch in raw if ch.isdigit())
    if not digits:
        return ""
    return ("+" + digits) if has_plus else digits


def _find_user_by_phone(phone):
    """Telefon raqam bo'yicha foydalanuvchini topadi (+ bilan yoki +siz)."""
    if not phone:
        return None
    candidates = {phone}
    if phone.startswith("+"):
        candidates.add(phone[1:])
    else:
        candidates.add("+" + phone)
    return User.objects.filter(phone__in=list(candidates)).first()


class DeleteAccountLookupView(APIView):
    """Telefon raqam bo'yicha hisobni qidiradi (o'chirishdan oldingi 1-qadam)."""
    permission_classes = [permissions.AllowAny]
    throttle_scope = "auth"

    def post(self, request):
        phone = _normalize_phone(request.data.get("phone"))
        if not phone:
            return Response({"detail": "Telefon raqam kiriting"}, status=status.HTTP_400_BAD_REQUEST)
        user = _find_user_by_phone(phone)
        if not user:
            return Response({"found": False})
        # Login talab qilinmaydi — begona odam to'liq ismni ko'rmasin
        return Response({
            "found": True,
            "full_name": _mask_name(user.full_name),
            "phone": _mask_phone(user.phone),
            "role": user.get_role_display(),
        })


def _mask_name(full_name):
    """'Ali Valiyev' -> 'A** V******'."""
    parts = (full_name or "").split()
    return " ".join(p[0] + "*" * (len(p) - 1) for p in parts)


def _check_delete_password(request):
    """(user, error_response) — telefon+parolni tekshiradi, urinishlar cheklangan."""
    phone = _normalize_phone(request.data.get("phone"))
    password = request.data.get("password") or ""
    ident = _digits(phone)
    if ident and _is_locked("password", ident):
        return None, _locked_response()
    user = _find_user_by_phone(phone)
    if not user or not user.check_password(password):
        if ident:
            _register_failure("password", ident)
        return None, Response({"valid": False, "detail": "Parol noto'g'ri"}, status=status.HTTP_400_BAD_REQUEST)
    _reset_failures("password", ident)
    return user, None


class DeleteAccountVerifyView(APIView):
    """Parolni tekshiradi (o'chirishdan oldingi 2-qadam)."""
    permission_classes = [permissions.AllowAny]
    throttle_scope = "auth"

    def post(self, request):
        user, err = _check_delete_password(request)
        if err:
            return err
        return Response({"valid": True})


class DeleteAccountConfirmView(APIView):
    """Parolni qayta tekshirib, hisobni butunlay o'chiradi (yakuniy qadam)."""
    permission_classes = [permissions.AllowAny]
    throttle_scope = "auth"

    def post(self, request):
        user, err = _check_delete_password(request)
        if err:
            return err
        user.delete()
        return Response({"detail": "Hisobingiz butunlay o'chirildi"}, status=status.HTTP_200_OK)


def _verified_register_session(request):
    """(pv, error_response) — ro'yxatdan o'tish uchun telefon Telegram orqali tasdiqlangan bo'lishi shart.

    Sessiya shu raqamga tegishli, maqsadi `register`, tasdiqlangan va yaqinda
    tasdiqlangan bo'lishi kerak. Aks holda istalgan raqamni tasdiqsiz ro'yxatdan
    o'tkazish yoki boshqa birovning Telegram'ini bog'lab olish mumkin edi.
    """
    pv = _pv_by_session(
        request.data.get("session_id"),
        purpose=PhoneVerificationPurpose.REGISTER,
        is_verified=True,
    )
    if not pv or _digits(pv.phone) != _digits(_normalize_phone(request.data.get("phone"))):
        return None, Response(
            {"detail": "Avval telefon raqamingizni Telegram orqali tasdiqlang."},
            status=status.HTTP_400_BAD_REQUEST,
        )
    if not pv.verified_at or timezone.now() - pv.verified_at > REGISTER_VERIFY_WINDOW:
        return None, Response(
            {"detail": "Tasdiqlash muddati tugagan. Raqamni qaytadan tasdiqlang."},
            status=status.HTTP_400_BAD_REQUEST,
        )
    return pv, None


def _attach_telegram(user, pv):
    """Tasdiqlash sessiyasidagi Telegram ma'lumotlarini foydalanuvchiga bog'lab, sessiyani o'chiradi."""
    if pv.telegram_user_id:
        user.telegram_id = pv.telegram_user_id
    if pv.telegram_username:
        user.telegram_username = pv.telegram_username
    user.save(update_fields=["telegram_id", "telegram_username"])
    pv.delete()  # bir sessiya bilan faqat bitta akkaunt


class RegisterView(generics.CreateAPIView):
    queryset = User.objects.all()
    serializer_class = RegisterSerializer
    permission_classes = [permissions.AllowAny]
    throttle_scope = "register"

    def create(self, request, *args, **kwargs):
        pv, err = _verified_register_session(request)
        if err:
            return err
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = serializer.save()
        _attach_telegram(user, pv)

        tokens = issue_tokens(
            user, request,
            device_id=request.data.get("device_id", ""),
            device_name=request.data.get("device_name", ""),
            create_session_without_device=False,
        )

        return Response(
            {
                "user": UserSerializer(user).data,
                "access": tokens["access"],
                "refresh": tokens["refresh"],
            },
            status=status.HTTP_201_CREATED,
        )


def _check_credentials(request):
    """Telefon + parolni tekshiradi. (user, error_response) qaytaradi.

    Bitta raqamga 15 daqiqada 5 tadan ko'p noto'g'ri parol — vaqtincha bloklanadi.
    """
    ident = _digits(request.data.get("phone"))
    if ident and _is_locked("password", ident):
        return None, _locked_response()
    ser = PhoneTokenObtainPairSerializer(
        data={"phone": request.data.get("phone"), "password": request.data.get("password")}
    )
    try:
        ser.is_valid(raise_exception=True)
    except Exception:
        if ident:
            _register_failure("password", ident)
        return None, Response(
            {"detail": "Telefon yoki parol noto'g'ri"}, status=status.HTTP_401_UNAUTHORIZED
        )
    _reset_failures("password", ident)
    return ser.user, None


class LoginView(APIView):
    """Telefon + parol bilan kirish.

    Bitta akkaunt faqat bitta qurilmada: boshqa qurilmada aktiv sessiya bo'lsa
    409 `code=other_device` qaytadi — ilova "Boshqa qurilmadan kirgansiz,
    u qurilmani chiqarib yuborasizmi?" deb so'raydi.
    """
    permission_classes = [permissions.AllowAny]
    authentication_classes = []
    throttle_scope = "auth"

    def post(self, request):
        user, err = _check_credentials(request)
        if err:
            return err
        device_id = (request.data.get("device_id") or "").strip()
        device_name = request.data.get("device_name", "")

        if not is_single_device_exempt(user):
            other = active_other_session(user, device_id)
            if other:
                return Response(
                    {
                        "code": "other_device",
                        "detail": "Siz boshqa qurilmadan kirgansiz.",
                        "device_name": other.device_name or "Boshqa qurilma",
                        "last_seen": other.last_seen,
                        "has_telegram": bool(user.telegram_id),
                    },
                    status=status.HTTP_409_CONFLICT,
                )

        tokens = issue_tokens(user, request, device_id=device_id, device_name=device_name)
        return Response({"access": tokens["access"], "refresh": tokens["refresh"]})


class ForceLoginRequestView(APIView):
    """"Ha, chiqarib yuboraman" — Telegramga tasdiqlash kodi yuboriladi."""
    permission_classes = [permissions.AllowAny]
    authentication_classes = []
    throttle_scope = "code_send"

    def post(self, request):
        user, err = _check_credentials(request)
        if err:
            return err

        PhoneVerification.objects.filter(
            phone=user.phone, purpose=PhoneVerificationPurpose.LOGIN, is_verified=False
        ).delete()
        code = _new_code()
        pv = PhoneVerification.objects.create(
            phone=user.phone,
            code=code,
            purpose=PhoneVerificationPurpose.LOGIN,
            expires_at=timezone.now() + timezone.timedelta(minutes=10),
        )

        sent = False
        if user.telegram_id:
            from .telegram_bot import send_telegram_message
            sent = send_telegram_message(
                user.telegram_id,
                "🔐 <b>TaxiScan — yangi qurilmadan kirish</b>\n\n"
                f"Tasdiqlash kodi: 👉 <code>{code}</code> 👈\n\n"
                "Kodni kiritsangiz, eski qurilma akkauntdan chiqariladi.\n"
                "Agar bu siz bo'lmasangiz — kodni hech kimga bermang!",
            )

        bot_username = getattr(settings, "TELEGRAM_BOT_USERNAME", "TaxiScan_auth_bot")
        resp = {
            "session_id": str(pv.session_id),
            "phone": user.phone,
            "sent": sent,
            "bot_url": f"https://t.me/{bot_username}?start=auth_{pv.session_id}",
            "bot_username": bot_username,
            "expires_in": 600,
        }
        if _expose_debug_code():
            resp["debug_code"] = code
        return Response(resp)


class ForceLoginConfirmView(APIView):
    """Kod to'g'ri bo'lsa — eski qurilmalar chiqariladi va shu qurilmaga kirish beriladi."""
    permission_classes = [permissions.AllowAny]
    authentication_classes = []
    throttle_scope = "code_check"

    def post(self, request):
        user, err = _check_credentials(request)
        if err:
            return err
        session_id = request.data.get("session_id")
        code = (request.data.get("code") or "").strip()
        ident = _digits(user.phone)
        if _is_locked("code", ident):
            return _locked_response()
        pv = _pv_by_session(session_id, purpose=PhoneVerificationPurpose.LOGIN)

        if not pv or pv.phone != user.phone:
            return Response({"detail": "Tasdiqlash sessiyasi topilmadi"}, status=status.HTTP_404_NOT_FOUND)
        if pv.is_expired:
            return Response({"detail": "Kod muddati tugagan. Qaytadan yuboring."}, status=status.HTTP_400_BAD_REQUEST)
        if not secrets.compare_digest(pv.code, code):
            _register_failure("code", ident)
            return Response({"detail": "Tasdiqlash kodi noto'g'ri"}, status=status.HTTP_400_BAD_REQUEST)
        _reset_failures("code", ident)

        if pv.telegram_user_id and not user.telegram_id:
            user.telegram_id = pv.telegram_user_id
            user.save(update_fields=["telegram_id"])
        pv.delete()

        kicked = revoke_sessions(user, "other_device")
        tokens = issue_tokens(
            user, request,
            device_id=(request.data.get("device_id") or "").strip(),
            device_name=request.data.get("device_name", ""),
        )
        return Response({
            "access": tokens["access"],
            "refresh": tokens["refresh"],
            "kicked": kicked,
            "detail": "Eski qurilma akkauntdan chiqarildi",
        })


class LogoutView(APIView):
    """Joriy qurilma sessiyasini yopadi (token shundan keyin ishlamaydi)."""
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        sid = request.auth.get("sid") if request.auth else None
        if sid:
            DeviceSession.objects.filter(sid=sid, revoked_at__isnull=True).update(
                revoked_at=timezone.now(), revoke_reason="logout"
            )
        # Chiqilgan telefonga push xabarlar kelmasin. Boshqa faol sessiya qolgan bo'lsa
        # (admin bir nechta qurilmada) — token tegilmaydi; yangi kirishda ilova uni qayta yuboradi.
        still_active = DeviceSession.objects.filter(
            user=request.user, revoked_at__isnull=True
        ).exists()
        if request.user.expo_push_token and not still_active:
            request.user.expo_push_token = ""
            request.user.save(update_fields=["expo_push_token"])
        return Response({"detail": "Chiqildi"})


class MeView(generics.RetrieveUpdateAPIView):
    serializer_class = UserSerializer
    permission_classes = [permissions.IsAuthenticated]
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    def get_object(self):
        return self.request.user


class ProfileCompletionView(generics.UpdateAPIView):
    """Ro'yxatdan o'tgandan keyin foydalanuvchi profilini to'ldiradi yoki o'tkazib yuboradi."""
    serializer_class = ProfileCompletionSerializer
    permission_classes = [permissions.IsAuthenticated]
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    def get_object(self):
        return self.request.user

    def patch(self, request, *args, **kwargs):
        return self.partial_update(request, *args, **kwargs)


class SimpleRegisterView(generics.CreateAPIView):
    """Telefon + parol bilan tezkor ro'yxatdan o'tish (profile keyin to'ldiriladi)."""
    permission_classes = [permissions.AllowAny]
    serializer_class = RegisterSerializer
    throttle_scope = "register"

    def create(self, request, *args, **kwargs):
        pv, err = _verified_register_session(request)
        if err:
            return err

        # Faqat phone, password, role majburiy
        data = {
            "phone": request.data.get("phone"),
            "password": request.data.get("password"),
            "password2": request.data.get("password2") or request.data.get("password"),
            "role": request.data.get("role", "passenger"),
            "first_name": request.data.get("first_name", ""),
            "last_name": request.data.get("last_name", ""),
            "city": request.data.get("city", "Tashkent"),
        }
        serializer = self.get_serializer(data=data)
        serializer.is_valid(raise_exception=True)
        user = serializer.save()

        # Telegram orqali tasdiqlangan — telegram ma'lumotlarini bog'laymiz
        _attach_telegram(user, pv)

        tokens = issue_tokens(
            user, request,
            device_id=request.data.get("device_id", ""),
            device_name=request.data.get("device_name", ""),
            create_session_without_device=False,
        )

        return Response(
            {
                "user": UserSerializer(user, context={"request": request}).data,
                "access": tokens["access"],
                "refresh": tokens["refresh"],
                "needs_profile": not user.profile_completed,
            },
            status=status.HTTP_201_CREATED,
        )


class SendVerificationCodeView(APIView):
    """Telegram bot orqali tasdiqlash sessiyasini boshlash."""
    permission_classes = [permissions.AllowAny]
    throttle_scope = "code_send"

    # Bu endpoint orqali faqat shu maqsadlar (LOGIN — force-login endpointi orqali)
    ALLOWED_PURPOSES = (PhoneVerificationPurpose.REGISTER, PhoneVerificationPurpose.PASSWORD_RESET)

    def post(self, request):
        raw_phone = request.data.get("phone", "")
        purpose = request.data.get("purpose", PhoneVerificationPurpose.REGISTER)
        phone = _normalize_phone(raw_phone)

        if purpose not in self.ALLOWED_PURPOSES:
            return Response({"detail": "Noto'g'ri so'rov"}, status=status.HTTP_400_BAD_REQUEST)

        if not phone or len(re.sub(r"\D", "", phone)) < 9:
            return Response(
                {"detail": "Telefon raqam noto'g'ri kiritildi"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Ro'yxatdan o'tish bo'lsa — raqam allaqachon mavjud emasligini tekshiramiz
        if purpose == PhoneVerificationPurpose.REGISTER:
            if _find_user_by_phone(phone):
                return Response(
                    {"detail": "Ushbu telefon raqam allaqachon ro'yxatdan o'tgan. Iltimos, tizimga kiring."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        # Parolni tiklash bo'lsa — raqam mavjudligini tekshiramiz
        if purpose == PhoneVerificationPurpose.PASSWORD_RESET:
            if not _find_user_by_phone(phone):
                return Response(
                    {"detail": "Ushbu telefon raqam bo'yicha hisob topilmadi."},
                    status=status.HTTP_404_NOT_FOUND,
                )

        # Eski tasdiqlanmagan sessiyalarni muddati tugagan qilamiz
        PhoneVerification.objects.filter(phone=phone, is_verified=False).delete()

        # Yangi 6 xonali tasdiqlash kodi
        code = _new_code()
        pv = PhoneVerification.objects.create(
            phone=phone,
            code=code,
            purpose=purpose,
            expires_at=timezone.now() + timezone.timedelta(minutes=10),
        )

        bot_username = getattr(settings, "TELEGRAM_BOT_USERNAME", "TaxiScan_auth_bot")
        bot_url = f"https://t.me/{bot_username}?start=auth_{pv.session_id}"

        # Agar foydalanuvchi avval telegram ulagan bo'lsa, xabarni to'g'ridan-to'g'ri yuboramiz
        existing_user = _find_user_by_phone(phone)
        if existing_user and existing_user.telegram_id:
            from .telegram_bot import send_telegram_message
            send_telegram_message(
                existing_user.telegram_id,
                f"🚕 <b>TaxiScan tasdiqlash kodi:</b>\n\n"
                f"👉 <code>{code}</code> 👈\n\n"
                f"Kod 10 daqiqa amal qiladi.",
            )

        resp = {
            "session_id": str(pv.session_id),
            "phone": phone,
            "bot_url": bot_url,
            "bot_username": bot_username,
            "expires_in": 600,
        }
        if _expose_debug_code():
            resp["debug_code"] = code

        return Response(resp, status=status.HTTP_200_OK)


def _find_pv(session_id, phone, **filters):
    """session_id (asosiy) yoki telefon bo'yicha eng so'nggi tasdiqlash sessiyasi."""
    if session_id:
        return _pv_by_session(session_id, **filters)
    if phone:
        return (
            PhoneVerification.objects.filter(phone=phone, **filters)
            .order_by("-created_at").first()
        )
    return None


class VerifyPhoneCodeView(APIView):
    """6 xonali kodni tekshirish."""
    permission_classes = [permissions.AllowAny]
    throttle_scope = "code_check"

    def post(self, request):
        session_id = request.data.get("session_id")
        code = (request.data.get("code") or "").strip()
        phone = _normalize_phone(request.data.get("phone", ""))

        pv = _find_pv(session_id, phone)

        if pv and _is_locked("code", _digits(pv.phone)):
            return _locked_response()

        if not pv:
            return Response(
                {"detail": "Tasdiqlash sessiyasi topilmadi"},
                status=status.HTTP_404_NOT_FOUND,
            )

        if pv.is_expired:
            return Response(
                {"detail": "Tasdiqlash kodi muddati tugagan. Qaytadan urinib ko'ring."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Kod har doim mos kelishi shart (Telegram kontakt ulashgani kodni o'zi tasdiqlamaydi)
        if not secrets.compare_digest(pv.code, code):
            _register_failure("code", _digits(pv.phone))
            return Response(
                {"detail": "Tasdiqlash kodi noto'g'ri"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        _reset_failures("code", _digits(pv.phone))

        pv.is_verified = True
        pv.verified_at = timezone.now()
        pv.save(update_fields=["is_verified", "verified_at"])

        return Response(
            {
                "verified": True,
                "session_id": str(pv.session_id),
                "phone": pv.phone,
                "detail": "Telefon raqami muvaffaqiyatli tasdiqlandi",
            },
            status=status.HTTP_200_OK,
        )


class CheckVerificationStatusView(APIView):
    """Mobil ilova Telegramda raqam ulashilganini avtomatik ushlab olishi uchun polling tekshiruvi."""
    permission_classes = [permissions.AllowAny]

    def get(self, request):
        session_id = request.query_params.get("session_id")
        phone = _normalize_phone(request.query_params.get("phone", ""))

        pv = _find_pv(session_id, phone)

        if not pv:
            return Response({"verified": False, "found": False})

        resp = {
            "found": True,
            "verified": pv.is_verified,
            # Telegram bot kodni yuborganmi (kontakt ulashilgan) — ilova kod kiritish oynasiga o'tadi
            "code_sent": bool(pv.telegram_user_id) or pv.is_verified,
            "is_expired": pv.is_expired,
            "code": pv.code if _expose_debug_code() else None,
        }
        # session_id faqat uni allaqachon bilgan mijozga qaytariladi. Telefon bo'yicha
        # so'ralsa bermaymiz — aks holda begona odam boshqaning tasdiqlangan
        # sessiyasini olib, uning raqamini o'zi ro'yxatdan o'tkazib qo'yishi mumkin edi.
        if session_id:
            resp["session_id"] = str(pv.session_id)
            resp["phone"] = pv.phone
        return Response(resp)


class PhonePasswordResetConfirmView(APIView):
    """Telefon raqam Telegram orqali tasdiqlanganidan so'ng yangi parol o'rnatish."""
    permission_classes = [permissions.AllowAny]
    throttle_scope = "code_check"

    def post(self, request):
        session_id = request.data.get("session_id")
        code = (request.data.get("code") or "").strip()
        phone = _normalize_phone(request.data.get("phone", ""))
        new_password = request.data.get("new_password", "")
        new_password2 = request.data.get("new_password2", "")

        if len(new_password) < 6:
            return Response({"detail": "Parol kamida 6 ta belgidan iborat bo'lsin"}, status=status.HTTP_400_BAD_REQUEST)
        if new_password != new_password2:
            return Response({"detail": "Parollar mos kelmaydi"}, status=status.HTTP_400_BAD_REQUEST)

        # Faqat parolni tiklash uchun ochilgan sessiya (ro'yxatdan o'tish yoki
        # Telegram bot yaratgan sessiya bilan parol almashtirib bo'lmaydi)
        pv = _find_pv(session_id, phone, purpose=PhoneVerificationPurpose.PASSWORD_RESET)

        if not pv:
            return Response({"detail": "Tasdiqlash sessiyasi topilmadi"}, status=status.HTTP_404_NOT_FOUND)

        ident = _digits(pv.phone)
        if _is_locked("code", ident):
            return _locked_response()

        if pv.is_expired:
            return Response({"detail": "Tasdiqlash kodi muddati tugagan"}, status=status.HTTP_400_BAD_REQUEST)

        if not secrets.compare_digest(pv.code, code):
            _register_failure("code", ident)
            return Response({"detail": "Tasdiqlash kodi noto'g'ri"}, status=status.HTTP_400_BAD_REQUEST)
        _reset_failures("code", ident)

        user = _find_user_by_phone(pv.phone)
        if not user:
            return Response({"detail": "Ushbu raqam bo'yicha foydalanuvchi topilmadi"}, status=status.HTTP_404_NOT_FOUND)

        user.set_password(new_password)
        if pv.telegram_user_id and not user.telegram_id:
            user.telegram_id = pv.telegram_user_id
        if pv.telegram_username and not user.telegram_username:
            user.telegram_username = pv.telegram_username
        user.save()

        pv.delete()
        return Response({"detail": "Parol muvaffaqiyatli yangilandi"})

