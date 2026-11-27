"""稽核 WP-11「公告與時區」：FE2-01（公告內文）、FE2-05（has_more）、FE2-09（列表不帶內文）、
FE2-04／BE2b-09（對外日期一律用台灣日期切）。

時區測試都用「UTC 前一日 16:00 之後」這個邊界：那時台灣已經是隔天 00:00 之後，
用 UTC 切日的舊寫法會差一天。
"""
from datetime import date, datetime, timedelta, timezone as dt_timezone
from unittest.mock import patch
from zoneinfo import ZoneInfo

from django.test import Client, SimpleTestCase, TestCase
from django.utils import timezone

from .crawler_sync import _format_display_date, _parse_aware_datetime, _parse_unpublish_at, build_announcement_defaults
from .models import Announcement, FeaturedTopic
from .serializers import PublicFeaturedTopicDetailSerializer

_TAIPEI = ZoneInfo("Asia/Taipei")
LIST_URL = '/adminapi/public/announcements/'


def _utc(*args):
    return datetime(*args, tzinfo=dt_timezone.utc)


def _published(**kwargs):
    kwargs.setdefault("created_by", "u")
    kwargs.setdefault("status", Announcement.STATUS_PUBLISHED)
    return Announcement.objects.create(**kwargs)


class PublicAnnouncementListFieldsTest(TestCase):
    """FE2-09：列表不帶完整內文與前台沒用到的 tribes，只用 has_body 告訴前台要不要給「展開內文」。"""

    def setUp(self):
        self.client = Client()

    def test_list_has_no_body_or_tribes_but_has_body_flag(self):
        _published(title="有內文", body="第一段\n第二段", tribes=["atayal"])
        _published(title="只有空白", body="  \n ")
        _published(title="沒有內文", body="")
        results = {r["title"]: r for r in self.client.get(LIST_URL).json()["results"]}
        for item in results.values():
            self.assertNotIn("body", item)
            self.assertNotIn("tribes", item)
        self.assertTrue(results["有內文"]["has_body"])
        self.assertFalse(results["只有空白"]["has_body"])
        self.assertFalse(results["沒有內文"]["has_body"])

    def test_limit_4_for_home_page(self):
        for i in range(6):
            _published(title=f"t{i}")
        data = self.client.get(f"{LIST_URL}?limit=4").json()
        self.assertEqual(len(data["results"]), 4)
        self.assertEqual(data["count"], 6)


class PublicAnnouncementHasMoreTest(TestCase):
    """FE2-05：has_more 依伺服器這次讀到的位置判斷。"""

    def setUp(self):
        self.client = Client()
        for i in range(5):
            _published(title=f"t{i}")

    def test_has_more_true_until_last_page(self):
        self.assertTrue(self.client.get(f"{LIST_URL}?limit=2").json()["has_more"])
        self.assertTrue(self.client.get(f"{LIST_URL}?limit=2&offset=2").json()["has_more"])
        last = self.client.get(f"{LIST_URL}?limit=2&offset=4").json()
        self.assertEqual(len(last["results"]), 1)
        self.assertFalse(last["has_more"])

    def test_exact_end_and_past_end_have_no_more(self):
        self.assertFalse(self.client.get(f"{LIST_URL}?limit=5").json()["has_more"])
        past = self.client.get(f"{LIST_URL}?limit=5&offset=10").json()
        self.assertEqual(past["results"], [])
        self.assertFalse(past["has_more"])


class PublicAnnouncementDetailTest(TestCase):
    """FE2-01：單則端點帶內文，可見條件與列表完全相同。"""

    def setUp(self):
        self.client = Client()

    def url(self, pk):
        return f"{LIST_URL}{pk}/"

    def test_published_returns_body_without_internal_fields(self):
        a = _published(title="公告", body="第一行\n<script>alert(1)</script>", reviewed_by="reviewer", review_comment="內部")
        response = self.client.get(self.url(a.pk))
        self.assertEqual(response.status_code, 200)
        data = response.json()
        # 內文原樣回傳（純文字），由前台當文字顯示；後端不轉 HTML
        self.assertEqual(data["body"], "第一行\n<script>alert(1)</script>")
        self.assertEqual(data["title"], "公告")
        self.assertTrue(data["has_body"])
        for leaked in ("created_by", "reviewed_by", "review_comment", "status", "tribes"):
            self.assertNotIn(leaked, data)

    def test_not_publicly_visible_is_404(self):
        now = timezone.now()
        hidden = [
            Announcement.objects.create(title="草稿", created_by="u", status=Announcement.STATUS_DRAFT),
            Announcement.objects.create(title="待審", created_by="u", status=Announcement.STATUS_PENDING_REVIEW),
            Announcement.objects.create(title="已下架", created_by="u", status=Announcement.STATUS_UNPUBLISHED),
            _published(title="排程未到", publish_at=now + timedelta(days=1)),
            _published(title="已過下架時間", unpublish_at=now - timedelta(minutes=1)),
            _published(title="已軟刪除", deleted_at=now),
        ]
        for a in hidden:
            self.assertEqual(self.client.get(self.url(a.pk)).status_code, 404, a.title)
        self.assertEqual(self.client.get(self.url(999999)).status_code, 404)

    def test_only_get_allowed(self):
        a = _published(title="公告", body="x")
        self.assertEqual(self.client.post(self.url(a.pk)).status_code, 405)


class PinUntilTaipeiDateTest(TestCase):
    """BE2b-09：pin_until 是台灣日期。台灣 11/26 00:30（UTC 11/25 16:30）時，置頂到 11/25 的已經過期。"""

    def setUp(self):
        self.client = Client()
        self.pinned = _published(title="置頂", is_pinned=True, pin_until=date(2026, 11, 25))
        self.newer = _published(title="較新的一般公告")
        # 置頂那則建立得比較早，只有「有效置頂」才會讓它排在前面
        Announcement.objects.filter(pk=self.pinned.pk).update(created_at=_utc(2026, 11, 1, 0, 0))
        Announcement.objects.filter(pk=self.newer.pk).update(created_at=_utc(2026, 11, 20, 0, 0))

    def titles_at(self, now):
        with patch("django.utils.timezone.now", return_value=now):
            return [r["title"] for r in self.client.get(LIST_URL).json()["results"]]

    def test_pin_expires_at_taipei_midnight_not_utc_midnight(self):
        # UTC 還是 11/25，但台灣已是 11/26：舊寫法（UTC 日期）會把這則當成還在置頂
        self.assertEqual(self.titles_at(_utc(2026, 11, 25, 16, 30)), ["較新的一般公告", "置頂"])

    def test_pin_still_active_through_the_taipei_day(self):
        # 台灣 11/25 23:59（UTC 15:59）：置頂到 11/25 仍有效
        self.assertEqual(self.titles_at(_utc(2026, 11, 25, 15, 59)), ["置頂", "較新的一般公告"])


class FeaturedTopicPublishedAtTaipeiTest(SimpleTestCase):
    """FE2-04／BE2b-09：專題發布日期以台灣日期輸出。"""

    def published_at(self, reviewed_at=None, created_at=None):
        topic = FeaturedTopic(title="t", reviewed_at=reviewed_at, created_at=created_at)
        return PublicFeaturedTopicDetailSerializer(topic).data["published_at"]

    def test_taipei_early_morning_approval_is_that_taipei_day(self):
        # UTC 11/25 16:00 = 台灣 11/26 00:00
        self.assertEqual(self.published_at(reviewed_at=_utc(2026, 11, 25, 16, 0)), "2026-11-26")
        self.assertEqual(self.published_at(reviewed_at=_utc(2026, 11, 25, 23, 59)), "2026-11-26")

    def test_just_before_taipei_midnight_stays_previous_day(self):
        self.assertEqual(self.published_at(reviewed_at=_utc(2026, 11, 25, 15, 59)), "2026-11-25")

    def test_falls_back_to_created_at_in_taipei(self):
        self.assertEqual(self.published_at(created_at=_utc(2026, 11, 25, 16, 30)), "2026-11-26")


class CrawlerSyncTaipeiDateTest(SimpleTestCase):
    """BE2b-09：tacp 的日期與不帶時區的時間都當台灣時間。"""

    def test_pure_end_date_unpublishes_at_next_taipei_midnight(self):
        # 結束日 8/14 → 台灣 8/15 00:00 = UTC 8/14 16:00（舊寫法是 UTC 8/15 00:00，多掛 8 小時）
        self.assertEqual(_parse_unpublish_at("2026-08-14"), _utc(2026, 8, 14, 16, 0))

    def test_naive_datetime_is_taipei_time(self):
        self.assertEqual(_parse_unpublish_at("2026-08-14T10:00:00"), _utc(2026, 8, 14, 2, 0))
        self.assertEqual(_parse_aware_datetime("2026-08-14T10:00:00"), _utc(2026, 8, 14, 2, 0))
        self.assertEqual(_parse_aware_datetime("2026-08-14"), _utc(2026, 8, 13, 16, 0))

    def test_explicit_offset_is_kept(self):
        self.assertEqual(_parse_unpublish_at("2026-08-14T10:00:00Z"), _utc(2026, 8, 14, 10, 0))

    def test_display_date_uses_taipei_date(self):
        # UTC 8/13 16:30 = 台灣 8/14 00:30
        self.assertEqual(_format_display_date("2026-08-13T16:30:00Z", None), "2026-08-14")
        self.assertEqual(_format_display_date("2026-08-14", "2026-08-16"), "2026-08-14 ~ 2026-08-16")
        self.assertEqual(_format_display_date("2026-08-14T00:30:00", None), "2026-08-14")

    def test_end_date_today_in_taipei_is_still_live_in_taipei_early_morning(self):
        # 台灣 8/14 07:00（UTC 8/13 23:00）同步，結束日 8/14：要下架在台灣 8/15 00:00，而且現在還沒過
        with patch("django.utils.timezone.now", return_value=_utc(2026, 8, 13, 23, 0)):
            defaults = build_announcement_defaults({"title": "活動", "source_key": "tacp:1", "end_date": "2026-08-14"})
        self.assertEqual(defaults["unpublish_at"], _utc(2026, 8, 14, 16, 0))

    def test_end_date_yesterday_in_taipei_is_not_scheduled(self):
        # 台灣 8/15 00:30（UTC 8/14 16:30）：結束日 8/14 已過，不設下架時間（舊寫法會以為還有 7.5 小時）
        with patch("django.utils.timezone.now", return_value=_utc(2026, 8, 14, 16, 30)):
            defaults = build_announcement_defaults({"title": "活動", "source_key": "tacp:1", "end_date": "2026-08-14"})
        self.assertIsNone(defaults["unpublish_at"])
