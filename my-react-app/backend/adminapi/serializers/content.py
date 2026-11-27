"""公告／首頁版位／考試時程覆寫，以及送審流程共用的 Reject/Approve
serializer（跨 Announcement 與題庫內容都會用到，見 quizbank.py 的
QuizVocabItemSerializer 等——放在這裡是因為 Announcement 是最早、最典型
的送審流程使用者，不是這兩個 serializer 只服務 Announcement）。"""
from collections.abc import Mapping
from zoneinfo import ZoneInfo

from config.tribes import TRIBE_IDS

from django.utils import timezone
from rest_framework import serializers

from ..models import Announcement, ExamScheduleOverride, FeaturedTopic, HomepageConfig, ContactPage, PrivacyPolicy, PromoVideo
from ..promo_media import public_media_url
from ..validators import normalize_marquee_items, normalize_story_steps, validate_cloudinary_image_url

# 前台讀者在台灣：對外顯示的「哪一天」一律用台灣日期（稽核 BE2b-09）
_TAIPEI = ZoneInfo("Asia/Taipei")


class AnnouncementSerializer(serializers.ModelSerializer):
    class Meta:
        model = Announcement
        fields = [
            'id', 'title', 'body', 'category', 'tribes', 'cover_image_url',
            'link_url', 'is_pinned', 'pin_until', 'publish_at', 'unpublish_at',
            'status', 'source', 'display_date_text', 'created_by', 'submitted_by',
            'submitted_at', 'reviewed_by', 'reviewed_at', 'review_comment',
            'created_at', 'updated_at',
        ]
        # 狀態機欄位（status 以下）一律由 views.py 的動作端點（submit/approve/
        # reject/...）改，不開放透過一般的 create/update 直接寫入——不然
        # editor 可以自己把 status 設成 published，繞過核准流程。source 只讀
        # 的理由不同：它是「這筆從哪來的」事實記錄，不該被任何 API 呼叫改掉
        # （crawler_sync.sync_crawler_announcements() 直接用 ORM 寫入，不經過
        # 這個 serializer）。display_date_text 則相反，刻意開放給後台編輯——
        # 爬蟲匯入的日期文字如果顯示有誤，允許人工修正。
        #
        # 注意：external_id 刻意不放進 fields——它是爬蟲匯入專用的去重鍵，
        # 如果透過這個 serializer 開放寫入，後台自建公告在沒有明確帶值時
        # DRF 會送出預設值（空字串），第二篇後台自建公告存檔時就會撞上
        # 這個欄位的 unique 約束而噴錯。
        read_only_fields = [
            'id', 'status', 'source', 'created_by', 'submitted_by', 'submitted_at',
            'reviewed_by', 'reviewed_at', 'review_comment',
            'created_at', 'updated_at',
        ]

    def validate_title(self, value):
        if not value.strip():
            raise serializers.ValidationError('標題不能空白')
        return value

    def validate_cover_image_url(self, value):
        # 稽核 BE2a-11：後台建立／編輯的封面圖只收 Cloudinary（與專題圖片同一規則）。
        # 爬蟲匯入的公告不經過這個 serializer；編輯時沒動這個欄位（原值是爬蟲來的外部網址）就放行。
        if self.instance is not None and value == self.instance.cover_image_url:
            return value
        validate_cloudinary_image_url(value)
        return value

    def validate_tribes(self, value):
        if not isinstance(value, list):
            raise serializers.ValidationError('tribes 必須是陣列')
        invalid = [t for t in value if t not in TRIBE_IDS]
        if invalid:
            raise serializers.ValidationError(f'不支援的族語：{", ".join(invalid)}')
        return value

    def validate(self, data):
        # is_pinned/pin_until、publish_at/unpublish_at 這兩組跨欄位規則
        # model.clean() 也有一份一樣的檢查（見 models.py 的說明：確保未來
        # 就算繞過 serializer 直接用 ORM 操作也擋得住）；這裡在 API 層先擋一次，
        # 讓錯誤能回傳成一般的 400 + 欄位訊息，而不是 model.clean() 丟出的
        # ValidationError 一路往外拋變成 500。
        is_pinned = data.get('is_pinned', getattr(self.instance, 'is_pinned', False))
        pin_until = data.get('pin_until', getattr(self.instance, 'pin_until', None))
        if is_pinned and not pin_until:
            raise serializers.ValidationError({'pin_until': '置頂必須設定到期日'})

        publish_at = data.get('publish_at', getattr(self.instance, 'publish_at', None))
        unpublish_at = data.get('unpublish_at', getattr(self.instance, 'unpublish_at', None))
        if unpublish_at and publish_at and unpublish_at <= publish_at:
            raise serializers.ValidationError({'unpublish_at': '下架時間必須晚於發布時間'})
        return data


class FeaturedTopicSerializer(serializers.ModelSerializer):
    """本期專題。欄位驗證全部寫在模型欄位的 validators（核准修改時 full_clean() 會重跑同一份）。

    狀態機與審核欄位一律唯讀，只能由動作端點改，不然 editor 可以自己把 status 設成 published。
    """

    class Meta:
        model = FeaturedTopic
        fields = [
            'id', 'title', 'summary', 'image_url', 'image_caption', 'link_url', 'category_label',
            'source_label', 'content', 'sort_order',
            'status', 'created_by', 'submitted_by', 'submitted_at', 'reviewed_by', 'reviewed_at',
            'review_comment', 'created_at', 'updated_at',
        ]
        read_only_fields = [
            'id', 'status', 'created_by', 'submitted_by', 'submitted_at', 'reviewed_by',
            'reviewed_at', 'review_comment', 'created_at', 'updated_at',
        ]


class PublicFeaturedTopicSerializer(serializers.ModelSerializer):
    """公開首頁用：不輸出任何狀態、審核者或建立者資訊。清單不帶文章內容（體積）；每張卡都連到 /topics/<id>。"""

    class Meta:
        model = FeaturedTopic
        fields = ['id', 'title', 'summary', 'image_url', 'category_label']


class PublicFeaturedTopicDetailSerializer(serializers.ModelSerializer):
    """專題文章頁用：只給已發布專題的閱讀內容，同樣不輸出任何內部欄位。"""

    published_at = serializers.SerializerMethodField()

    class Meta:
        model = FeaturedTopic
        fields = [
            'id', 'title', 'summary', 'image_url', 'image_caption', 'category_label',
            'source_label', 'content', 'published_at',
        ]

    def get_published_at(self, obj):
        # 核准時間就是上線時間；從沒經過審核流程的資料退回建立時間。
        # 稽核 FE2-04／BE2b-09：全站 TIME_ZONE 是 UTC，直接 .date() 取的是 UTC 日期，
        # 台灣凌晨 0–8 點核准的專題會顯示成前一天；讀者都在台灣，改以台灣日期輸出。
        return timezone.localtime(obj.reviewed_at or obj.created_at, _TAIPEI).date().isoformat()


class RejectSerializer(serializers.Serializer):
    # 退件一定要附理由，不然送審者不知道要改哪裡——跟前端原型「審查意見：
    # 退件時必填」的規格一致。
    review_comment = serializers.CharField(max_length=1000, trim_whitespace=True)

    def validate_review_comment(self, value):
        if not value.strip():
            raise serializers.ValidationError('退件必須填寫審查意見')
        return value


class ApproveSerializer(serializers.Serializer):
    # 核准時的意見是選填備註，不像退件那樣強制。
    review_comment = serializers.CharField(max_length=1000, allow_blank=True, required=False, default='')


class ExamScheduleOverrideSerializer(serializers.ModelSerializer):
    class Meta:
        model = ExamScheduleOverride
        fields = ['phase', 'label', 'start_date', 'end_date', 'is_active', 'updated_by', 'updated_at']
        read_only_fields = ['updated_by', 'updated_at']

    def validate(self, data):
        # model.clean() 也有一份一樣的檢查，這裡在 API 層先擋，錯誤才能回傳
        # 成一般的 400 + 欄位訊息（理由跟 AnnouncementSerializer.validate 一致）。
        start_date = data.get('start_date', getattr(self.instance, 'start_date', None))
        end_date = data.get('end_date', getattr(self.instance, 'end_date', None))
        if end_date and start_date and end_date < start_date:
            raise serializers.ValidationError({'end_date': '結束日期不能早於開始日期'})
        return data


class HomepageConfigSerializer(serializers.ModelSerializer):
    class Meta:
        model = HomepageConfig
        fields = [
            'hero_image_url', 'hero_link_url', 'hero_title_override',
            'show_news_section', 'show_calendar_section', 'news_display_count',
            'button1_enabled', 'button2_enabled', 'button3_enabled',
            'active_promo_video',
            'marquee_items', 'show_marquee', 'tagline', 'show_tagline', 'quote_text', 'show_quote',
            'notice_enabled', 'notice_text', 'notice_link_url', 'notice_starts_at', 'notice_ends_at',
            'story_enabled', 'story_kicker', 'story_steps',
            'updated_by', 'updated_at',
        ]
        read_only_fields = ['updated_by', 'updated_at']

    def validate_notice_link_url(self, value):
        # 通知條連結最終是公開首頁的 <a href>：與主打圖連結同一規則（內部路徑或 https）
        return self.validate_hero_link_url(value)

    def validate(self, attrs):
        # 通知條的跨欄位規則：結束時間必須晚於開始時間；啟用時一定要有文字。
        # PATCH 只帶部分欄位時，用資料庫現值補齊再檢查。
        attrs = super().validate(attrs)
        current = self.instance
        def pick(name):
            if name in attrs:
                return attrs[name]
            return getattr(current, name, None) if current is not None else None
        starts, ends = pick('notice_starts_at'), pick('notice_ends_at')
        errors = {}
        if starts and ends and ends <= starts:
            errors['notice_ends_at'] = ['結束時間必須晚於開始時間']
        if pick('notice_enabled') and not (pick('notice_text') or '').strip():
            errors['notice_text'] = ['啟用通知條時必須填寫文字']
        if errors:
            raise serializers.ValidationError(errors)
        return attrs

    def validate_story_steps(self, value):
        # 模型欄位的 validator 負責型別、步數與長度；這裡只做儲存前正規化（文字去前後空白、丟掉順序外的雜訊）
        return normalize_story_steps(value)

    def validate_marquee_items(self, value):
        # 模型欄位的 validator 已檢查型別與長度；這裡負責儲存前正規化：每項去前後空白。
        return normalize_marquee_items(value)

    def to_internal_value(self, data):
        # 關聯欄位在 DRF 裡會把 1.5 這類值交給資料庫層轉成整數（int(1.5)=1），於是「1.5」被當成
        # 影片 1 啟用，且結果取決於資料庫剛好有沒有 id=1 的那筆。ID 只收整數（不含布林）或 null，其他一律 400。
        if isinstance(data, Mapping) and data.get('active_promo_video') is not None:
            video_id = data['active_promo_video']
            # 範圍限制：超過資料庫整數欄位上限的值（如 10**30）在某些資料庫會變成 500，不該走到查詢那一步。
            if isinstance(video_id, bool) or not isinstance(video_id, int) or not 1 <= video_id <= 2**31 - 1:
                raise serializers.ValidationError({'active_promo_video': ['影片 ID 必須是正整數']})
        return super().to_internal_value(data)

    def validate_active_promo_video(self, value):
        # 沒有影片檔的紀錄不能啟用，否則公開首頁會拿到一個播不了的影片（可為空 = 停用）。
        if value is not None and not value.video_path:
            raise serializers.ValidationError('這支影片還沒有上傳影片檔，無法啟用')
        return value

    def validate_hero_link_url(self, value):
        # 這個欄位最終會變成公開首頁的 <a href>，任何訪客都會執行到——只接受
        # 內部相對路徑（開頭 "/" 但不是 "//"，避免 protocol-relative URL 被
        # 瀏覽器當成外部網址，跟這個專案登入頁 next 參數的開放重導向防護
        # 同一個理由）或 http(s) 網址，擋掉 javascript: 之類的危險 scheme。
        if not value:
            return value
        # 瀏覽器的 WHATWG URL 解析對 http(s) 這類 special scheme 會把反斜線
        # 視同斜線——"/\evil.example/path" 這種字串用純字串比對看起來是
        # 「以單一 / 開頭、不是 //」的合法內部路徑，瀏覽器卻可能解讀成
        # protocol-relative 的外部網址，等於防護被繞過（獨立審查找到的
        # 問題，跟這個專案登入頁 next 參數先前修過的同一類漏洞）。判斷前
        # 先把反斜線正規化成正斜線再檢查，貼近瀏覽器實際的解析行為。
        normalized = value.replace('\\', '/')
        if normalized.startswith('/') and not normalized.startswith('//'):
            return value
        # 外部網址只收 https：http 連結在公開首頁會讓訪客被帶去不加密的網站，
        # 也容易被中途竄改；管理者貼 http 網址時要求改成 https。
        if value.startswith('https://'):
            return value
        raise serializers.ValidationError('連結必須是內部路徑（以 / 開頭）或 https 網址')

    def validate_hero_image_url(self, value):
        # 公開首頁會直接載入這張圖，每位訪客的瀏覽器都會連過去。只收 Cloudinary（後台上傳元件
        # 回傳的就是這種網址），與專題圖片同一規則（稽核 FE-3）：任意 https 主機會讓第三方看到
        # 訪客 IP，也讓 CSP 的 img-src 無法列白名單。http、ftp 等其他 scheme 也一併被擋下。
        # 舊資料若存的是其他主機的圖片，下次儲存這個欄位時需要重新上傳。
        validate_cloudinary_image_url(value)
        return value

    def validate_news_display_count(self, value):
        if not (1 <= value <= 20):
            raise serializers.ValidationError('消息顯示筆數必須介於 1 到 20 之間')
        return value


class PublicHomepageConfigSerializer(serializers.ModelSerializer):
    # 啟用中的宣傳影片：沒有啟用時是 null；有啟用就輸出物件，即使檔案不見了也不變成 null，
    # 這樣前台仍拿得到封面與逐字稿（HOMEPAGE_CONTRACT.md 4.1）。URL 一律是同網域相對路徑或 null。
    promo_video = serializers.SerializerMethodField()
    # 頂部通知條：只在已啟用、有文字、目前在有效期間內時輸出 {text, link_url}，其餘 null；
    # 不輸出啟用旗標與時間窗，公開端點不洩漏還沒到期的排程內容
    notice = serializers.SerializerMethodField()
    # 捲動敘事：{enabled, kicker, steps}。關閉時不輸出內容（內容留在資料庫，重新開啟即可）；
    # steps 為空陣列代表「前台用內建預設文案」，前台不能因此整段消失（HOMEPAGE_CONTRACT.md 3.5）
    story = serializers.SerializerMethodField()

    class Meta:
        model = HomepageConfig
        # 公開首頁讀取用，不含 updated_by／updated_at 這些後台維運資訊。
        fields = [
            'hero_image_url', 'hero_link_url', 'hero_title_override',
            'show_news_section', 'show_calendar_section', 'news_display_count',
            'button1_enabled', 'button2_enabled', 'button3_enabled',
            'promo_video', 'notice', 'story',
            'marquee_items', 'show_marquee', 'tagline', 'show_tagline', 'quote_text', 'show_quote',
        ]

    def get_notice(self, obj):
        return obj.active_notice()

    def get_story(self, obj):
        if not obj.story_enabled:
            return {'enabled': False, 'kicker': '', 'steps': []}
        return {
            'enabled': True,
            'kicker': (obj.story_kicker or '').strip(),
            'steps': obj.story_steps or [],
        }

    def to_representation(self, instance):
        data = super().to_representation(instance)
        # 開關關閉時不輸出內容：管理者可能先存了還沒要公開的文案再關掉開關，
        # 內容留在資料庫（重新開啟即可發布），但不能從公開端點被讀走。
        for toggle, field in (
            ('show_marquee', 'marquee_items'),
            ('show_tagline', 'tagline'),
            ('show_quote', 'quote_text'),
        ):
            if not data[toggle]:
                data[field] = [] if field == 'marquee_items' else ''
        return data

    def get_promo_video(self, obj):
        video = obj.active_promo_video
        if video is None:
            return None
        video_url = public_media_url(video.video_path)
        return {
            'id': video.pk,
            'title': video.title,
            'description': video.description,
            'video_url': video_url,
            'cover_url': public_media_url(video.cover_path),
            'caption_url': public_media_url(video.caption_path),
            'transcript': video.transcript,
            'duration_seconds': video.duration_seconds,
            'available': video_url is not None,
        }


class PromoVideoSerializer(serializers.ModelSerializer):
    """後台宣傳影片。只有標題、說明、逐字稿可寫；路徑、長度、檔案大小只能由上傳端點寫入。

    上傳端點需要把「目前啟用哪一支」傳進來避免每筆多查一次，經由 context["active_id"]。
    """

    is_active = serializers.SerializerMethodField()
    video_url = serializers.SerializerMethodField()
    cover_url = serializers.SerializerMethodField()
    caption_url = serializers.SerializerMethodField()

    class Meta:
        model = PromoVideo
        fields = [
            'id', 'title', 'description', 'transcript',
            'video_path', 'cover_path', 'caption_path', 'duration_seconds', 'size_bytes',
            'is_active', 'video_url', 'cover_url', 'caption_url',
            'created_by', 'created_at', 'updated_at',
        ]
        read_only_fields = [
            'id', 'video_path', 'cover_path', 'caption_path', 'duration_seconds', 'size_bytes',
            'created_by', 'created_at', 'updated_at',
        ]

    def get_is_active(self, obj):
        active_id = self.context.get('active_id')
        return active_id is not None and active_id == obj.pk

    # 公開網址欄位為空代表「沒有這個檔案，或檔案遺失」；後台據此顯示「檔案遺失」警示
    def get_video_url(self, obj):
        return public_media_url(obj.video_path)

    def get_cover_url(self, obj):
        return public_media_url(obj.cover_path)

    def get_caption_url(self, obj):
        return public_media_url(obj.caption_path)


class PublicAnnouncementSerializer(serializers.ModelSerializer):
    # 稽核 FE2-01／FE2-09：列表不帶完整內文（首頁只顯示 4 則標題，原本每則都附整篇 body），
    # 只告訴前台「有沒有內文」，要讀內文時再打單則端點（PublicAnnouncementDetailSerializer）。
    has_body = serializers.SerializerMethodField()

    class Meta:
        model = Announcement
        # 給首頁公開讀取用（見 views.py 的 public_announcement_list，任何人
        # 不需登入即可打）：只給前台會用到的展示欄位，刻意不含 status／
        # created_by／submitted_by／reviewed_by／review_comment 這些後台
        # 工作流程與人員資訊——沒有理由讓匿名訪客看到是誰審核、誰寫的內部意見。
        # tribes 前台沒有用到（稽核 FE2-09），一併拿掉。
        fields = [
            'id', 'title', 'category',
            'cover_image_url', 'link_url', 'is_pinned', 'publish_at',
            'display_date_text', 'source_tag', 'has_body',
        ]

    def get_has_body(self, obj):
        return bool((obj.body or '').strip())


class PublicAnnouncementDetailSerializer(PublicAnnouncementSerializer):
    """單則公告（稽核 FE2-01）：列表欄位再加上內文。內文是後台純文字欄位，前台以純文字顯示、不當 HTML。"""

    class Meta(PublicAnnouncementSerializer.Meta):
        fields = PublicAnnouncementSerializer.Meta.fields + ['body']


class PrivacyPolicySerializer(serializers.ModelSerializer):
    class Meta:
        model = PrivacyPolicy
        fields = ['content', 'updated_by', 'updated_at']
        read_only_fields = ['updated_by', 'updated_at']


class PublicPrivacyPolicySerializer(serializers.ModelSerializer):
    class Meta:
        model = PrivacyPolicy
        # 公開頁不含 updated_by 這類後台維運資訊
        fields = ['content', 'updated_at']


class ContactPageSerializer(serializers.ModelSerializer):
    class Meta:
        model = ContactPage
        fields = ['content', 'updated_by', 'updated_at']
        read_only_fields = ['updated_by', 'updated_at']


class PublicContactPageSerializer(serializers.ModelSerializer):
    class Meta:
        model = ContactPage
        fields = ['content', 'updated_at']
