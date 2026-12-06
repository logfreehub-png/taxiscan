from rest_framework import serializers
from django.contrib.auth import get_user_model
from apps.billing.models import Subscription, Card, Transaction
from apps.taxi.models import PriceEstimate, FavoriteRoute

User = get_user_model()


class AdminCardSerializer(serializers.ModelSerializer):
    class Meta:
        model = Card
        fields = ("id", "holder_name", "card_last4", "card_type",
                  "expiry_month", "expiry_year", "is_default", "created_at")


class AdminTransactionSerializer(serializers.ModelSerializer):
    user_phone = serializers.CharField(source="user.phone", read_only=True)
    user_name = serializers.CharField(source="user.full_name", read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)

    class Meta:
        model = Transaction
        fields = ("id", "user", "user_phone", "user_name",
                  "amount_usd", "amount_uzs", "status", "status_display",
                  "card_last4", "description", "error_message",
                  "external_id", "created_at")


class AdminSubscriptionSerializer(serializers.ModelSerializer):
    is_active = serializers.BooleanField(read_only=True)
    days_left = serializers.IntegerField(read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)

    class Meta:
        model = Subscription
        fields = ("id", "status", "status_display", "is_active", "days_left",
                  "started_at", "expires_at", "auto_renew", "monthly_price_usd",
                  "last_charge_at", "next_charge_at")


class AdminAccountSerializer(serializers.ModelSerializer):
    """Superadmin yaratadigan/ko'radigan admin akkaunt."""
    full_name = serializers.CharField(read_only=True)
    password = serializers.CharField(write_only=True, min_length=4, required=True)
    created_by_name = serializers.SerializerMethodField(read_only=True)

    class Meta:
        model = User
        fields = ("id", "phone", "first_name", "last_name", "full_name",
                  "password", "is_active", "date_joined", "last_login",
                  "created_by", "created_by_name")
        read_only_fields = ("id", "date_joined", "last_login", "created_by")

    def get_created_by_name(self, obj):
        return obj.created_by.full_name if obj.created_by_id else None

    def validate_phone(self, value):
        value = (value or "").strip()
        qs = User.objects.filter(phone=value)
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError("Bu telefon raqam band.")
        return value

    def create(self, validated_data):
        password = validated_data.pop("password")
        phone = validated_data["phone"]
        request = self.context.get("request")
        user = User(
            phone=phone,
            username=phone,
            role="admin",
            is_staff=True,
            is_superuser=False,
            profile_completed=True,
            first_name=validated_data.get("first_name", ""),
            last_name=validated_data.get("last_name", ""),
            is_active=validated_data.get("is_active", True),
            created_by=request.user if request else None,
        )
        user.set_password(password)
        user.save()
        return user


def normalize_uz_phone(raw) -> str:
    """Admin kiritgan raqamni bazadagi formatga keltiradi: +998XXXXXXXXX.

    909006795 / 998909006795 / +998 90 900-67-95 — hammasi +998909006795 bo'ladi.
    Noto'g'ri bo'lsa bo'sh satr.
    """
    digits = "".join(ch for ch in str(raw or "") if ch.isdigit())
    if len(digits) == 9:
        digits = "998" + digits
    if len(digits) == 12 and digits.startswith("998"):
        return "+" + digits
    return ""


class AdminUserCreateSerializer(serializers.ModelSerializer):
    """Admin foydalanuvchini o'zi ro'yxatdan o'tkazadi — Telegram tasdiqlash so'ralmaydi.

    Mobil ilovadagi ro'yxatdan o'tish (RegisterSerializer) bilan bir xil natija:
    username = telefon, parol, bepul sinov obunasi. Foydalanuvchi shu telefon va
    parol bilan ilovaga kiradi (login Telegram talab qilmaydi).
    """
    password = serializers.CharField(write_only=True, min_length=6)
    role = serializers.ChoiceField(choices=[("passenger", "Yo'lovchi"), ("driver", "Haydovchi")],
                                   default="passenger")
    full_name = serializers.CharField(read_only=True)

    class Meta:
        model = User
        fields = ("id", "phone", "password", "first_name", "last_name", "full_name",
                  "role", "city", "date_joined")
        read_only_fields = ("id", "date_joined")
        # phone: model unique tekshiruvi o'rniga validate_phone (+/+siz variantlar, tushunarli xabar)
        extra_kwargs = {"city": {"required": False}, "phone": {"validators": []}}

    def validate_phone(self, value):
        phone = normalize_uz_phone(value)
        if not phone:
            raise serializers.ValidationError(
                "Telefon raqam noto'g'ri. Masalan: +998901234567 yoki 901234567")
        if User.objects.filter(phone__in=[phone, phone[1:]]).exists():
            raise serializers.ValidationError("Bu telefon raqam bilan allaqachon ro'yxatdan o'tilgan.")
        return phone

    def create(self, validated_data):
        from datetime import timedelta
        from django.utils import timezone
        from apps.billing.models import SubscriptionStatus, free_trial_days

        password = validated_data.pop("password")
        request = self.context.get("request")
        user = User(
            username=validated_data["phone"],
            created_by=request.user if request else None,
            **validated_data,
        )
        user.set_password(password)
        user.save()
        # Bepul sinov muddati — ilovadan ro'yxatdan o'tgandagi kabi
        Subscription.objects.create(
            user=user,
            status=SubscriptionStatus.TRIAL,
            expires_at=timezone.now() + timedelta(days=free_trial_days()),
        )
        return user


class AdminUserListSerializer(serializers.ModelSerializer):
    """User ro'yxati uchun qisqartirilgan serializer."""
    full_name = serializers.CharField(read_only=True)
    age = serializers.IntegerField(read_only=True)
    subscription_status = serializers.SerializerMethodField()
    total_spent_uzs = serializers.SerializerMethodField()
    transactions_count = serializers.SerializerMethodField()
    avatar_url = serializers.SerializerMethodField()
    inactive_days = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = ("id", "phone", "full_name", "first_name", "last_name",
                  "role", "city", "age", "gender", "has_card", "card_last4",
                  "profile_completed", "demand_access", "is_active", "avatar_url",
                  "subscription_status", "total_spent_uzs", "transactions_count",
                  "date_joined", "last_login", "last_seen",
                  "total_seconds_active", "inactive_days")

    def get_avatar_url(self, obj):
        if not obj.avatar:
            return None
        req = self.context.get("request")
        url = obj.avatar.url
        return req.build_absolute_uri(url) if req else url

    def get_inactive_days(self, obj):
        from django.utils import timezone
        if not obj.last_seen:
            return None
        delta = timezone.now() - obj.last_seen
        return delta.days

    def get_subscription_status(self, obj):
        sub = getattr(obj, "subscription", None)
        return sub.status if sub else None

    def get_total_spent_uzs(self, obj):
        return sum(t.amount_uzs for t in obj.transactions.filter(status="success"))

    def get_transactions_count(self, obj):
        return obj.transactions.count()


class AdminUserDetailSerializer(serializers.ModelSerializer):
    """Foydalanuvchining barcha ma'lumotlari."""
    full_name = serializers.CharField(read_only=True)
    age = serializers.IntegerField(read_only=True)
    avatar_url = serializers.SerializerMethodField()
    subscription = AdminSubscriptionSerializer(read_only=True)
    cards = AdminCardSerializer(many=True, read_only=True)
    transactions = serializers.SerializerMethodField()
    estimates_count = serializers.SerializerMethodField()
    total_spent_uzs = serializers.SerializerMethodField()
    failed_transactions = serializers.SerializerMethodField()
    activity_chart = serializers.SerializerMethodField()
    inactive_days = serializers.SerializerMethodField()
    sessions_count = serializers.SerializerMethodField()
    avg_session_seconds = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = ("id", "phone", "username", "full_name", "first_name", "last_name",
                  "role", "city", "age", "date_of_birth", "gender",
                  "avatar_url", "home_lat", "home_lng",
                  "has_card", "card_last4", "profile_completed", "demand_access",
                  "is_active", "date_joined", "last_login", "last_seen",
                  "total_seconds_active", "inactive_days",
                  "sessions_count", "avg_session_seconds",
                  "subscription", "cards", "transactions", "activity_chart",
                  "estimates_count", "total_spent_uzs", "failed_transactions")

    def get_inactive_days(self, obj):
        from django.utils import timezone
        if not obj.last_seen:
            return None
        return (timezone.now() - obj.last_seen).days

    def get_sessions_count(self, obj):
        return obj.sessions.count()

    def get_avg_session_seconds(self, obj):
        sessions = obj.sessions.all()
        if not sessions:
            return 0
        total = sum(s.duration_seconds for s in sessions)
        return int(total / len(sessions))

    def get_activity_chart(self, obj):
        """Oxirgi 30 kunda kuniga nechi soniya aktiv bo'lganligi."""
        from django.utils import timezone
        from datetime import timedelta
        now = timezone.now()
        chart = []
        for i in range(30):
            day_start = (now - timedelta(days=29 - i)).replace(
                hour=0, minute=0, second=0, microsecond=0
            )
            day_end = day_start + timedelta(days=1)
            day_sessions = obj.sessions.filter(
                started_at__gte=day_start, started_at__lt=day_end
            )
            seconds = sum(s.duration_seconds for s in day_sessions)
            chart.append({
                "date": day_start.date().isoformat(),
                "seconds": seconds,
                "minutes": round(seconds / 60, 1),
                "sessions": day_sessions.count(),
            })
        return chart

    def get_avatar_url(self, obj):
        if not obj.avatar:
            return None
        req = self.context.get("request")
        url = obj.avatar.url
        return req.build_absolute_uri(url) if req else url

    def get_transactions(self, obj):
        txns = obj.transactions.order_by("-created_at")[:50]
        return AdminTransactionSerializer(txns, many=True).data

    def get_estimates_count(self, obj):
        return obj.price_estimates.count()

    def get_total_spent_uzs(self, obj):
        return sum(t.amount_uzs for t in obj.transactions.filter(status="success"))

    def get_failed_transactions(self, obj):
        return obj.transactions.filter(status="failed").count()
