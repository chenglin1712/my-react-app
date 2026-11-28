from django.urls import path

from . import (
    ai_assistant_views, ai_feedback_views, csp_report_views, ai_usage_views, analytics_views, dictionary_grammar_views, dictionary_import_views, dictionary_taxonomy_views,
    dictionary_views, exam_schedule_admin_views, featured_topic_views, feature_flag_views, game_config_views,
    homepage_config_views, internal_views, moderation_views, promo_video_views, quizbank_views, site_page_views, ai_quiz_draft_views,
    morphology_capability_views, rate_limit_views, review_queue_views, system_cache_views, user_views, verification_views, views,
)


def _content_urls(prefix, content_views):
    """QuizVocabItem／QuizClozePassage／QuizSituationItem 三種內容的路由
    形狀完全一樣，用這個小工廠避免複製貼上 7 條路由 x 3 次。"""
    return [
        path(f'{prefix}/', content_views["list"]),
        path(f'{prefix}/<int:pk>/', content_views["detail"]),
        path(f'{prefix}/<int:pk>/submit/', content_views["submit"]),
        path(f'{prefix}/<int:pk>/withdraw/', content_views["withdraw"]),
        path(f'{prefix}/<int:pk>/approve/', content_views["approve"]),
        path(f'{prefix}/<int:pk>/reject/', content_views["reject"]),
        path(f'{prefix}/<int:pk>/unpublish/', content_views["unpublish"]),
        # 編輯已發布/已啟用內容用（見 revisions.py）：不動正在生效的那一列，
        # 提案的新內容先存在 PendingRevision，核准後才套用回去。
        path(f'{prefix}/<int:pk>/pending-revision/', content_views["pending_revision"]),
        path(f'{prefix}/<int:pk>/pending-revision/approve/', content_views["approve_revision"]),
        path(f'{prefix}/<int:pk>/pending-revision/reject/', content_views["reject_revision"]),
    ]


urlpatterns = [
    path('announcements/', views.announcement_list),
    path('announcements/<int:pk>/', views.announcement_detail),
    path('announcements/<int:pk>/submit/', views.announcement_submit),
    path('announcements/<int:pk>/withdraw/', views.announcement_withdraw),
    path('announcements/<int:pk>/approve/', views.announcement_approve),
    path('announcements/<int:pk>/reject/', views.announcement_reject),
    path('announcements/<int:pk>/unpublish/', views.announcement_unpublish),
    path('announcements/<int:pk>/republish/', views.announcement_republish),
    path('announcements/<int:pk>/pending-revision/', views.announcement_pending_revision),
    path('announcements/<int:pk>/pending-revision/approve/', views.announcement_revision_approve),
    path('announcements/<int:pk>/pending-revision/reject/', views.announcement_revision_reject),
    path('announcements/sync-crawler/', views.announcement_sync_crawler),
    path('audit-log/', views.audit_log_list),
    path('public/announcements/', views.public_announcement_list),
    path('public/announcements/<int:pk>/', views.public_announcement_detail),
    path('public/csp-report/', csp_report_views.csp_report),
    path('exam-schedule/', exam_schedule_admin_views.exam_schedule_admin),
    path('exam-schedule/overrides/<str:phase>/', exam_schedule_admin_views.exam_schedule_override_detail),
    path('featured-topics/', featured_topic_views.featured_topic_list),
    path('featured-topics/<int:pk>/', featured_topic_views.featured_topic_detail),
    path('featured-topics/<int:pk>/submit/', featured_topic_views.featured_topic_submit),
    path('featured-topics/<int:pk>/withdraw/', featured_topic_views.featured_topic_withdraw),
    path('featured-topics/<int:pk>/approve/', featured_topic_views.featured_topic_approve),
    path('featured-topics/<int:pk>/reject/', featured_topic_views.featured_topic_reject),
    path('featured-topics/<int:pk>/unpublish/', featured_topic_views.featured_topic_unpublish),
    path('featured-topics/<int:pk>/republish/', featured_topic_views.featured_topic_republish),
    path('featured-topics/<int:pk>/pending-revision/', featured_topic_views.featured_topic_pending_revision),
    path('featured-topics/<int:pk>/pending-revision/approve/', featured_topic_views.featured_topic_revision_approve),
    path('featured-topics/<int:pk>/pending-revision/reject/', featured_topic_views.featured_topic_revision_reject),
    path('public/featured-topics/', featured_topic_views.public_featured_topics),
    path('public/featured-topics/<int:pk>/', featured_topic_views.public_featured_topic_detail),
    path('promo-videos/', promo_video_views.promo_video_list),
    path('promo-videos/<int:pk>/', promo_video_views.promo_video_detail),
    path('promo-videos/<int:pk>/video/', promo_video_views.promo_video_upload_video),
    path('promo-videos/<int:pk>/cover/', promo_video_views.promo_video_upload_cover),
    path('promo-videos/<int:pk>/caption/', promo_video_views.promo_video_upload_caption),
    path('promo-videos/<int:pk>/clear-cover/', promo_video_views.promo_video_clear_cover),
    path('promo-videos/<int:pk>/clear-caption/', promo_video_views.promo_video_clear_caption),
    path('homepage-config/', homepage_config_views.homepage_config_admin),
    path('public/homepage-config/', homepage_config_views.public_homepage_config),
    path('privacy-policy/', site_page_views.privacy_policy_admin),
    path('public/privacy-policy/', site_page_views.public_privacy_policy),
    path('contact-page/', site_page_views.contact_page_admin),
    path('public/contact-page/', site_page_views.public_contact_page),
    *_content_urls('quiz-bank/vocab', quizbank_views.quiz_vocab_views),
    *_content_urls('quiz-bank/cloze', quizbank_views.quiz_cloze_views),
    path('quiz-bank/situations/ai-draft/', ai_quiz_draft_views.situation_ai_draft),
    *_content_urls('quiz-bank/situations', quizbank_views.quiz_situation_views),
    *_content_urls('quiz-bank/true-false', quizbank_views.quiz_true_false_views),
    *_content_urls('quiz-bank/choice', quizbank_views.quiz_choice_views),
    path('quiz-bank/sources/', quizbank_views.quiz_source_config_list),
    path('quiz-bank/sources/<str:tribe>/', quizbank_views.quiz_source_config_detail),
    path('irt-config/', quizbank_views.irt_config_admin),
    path('public/irt-config/', quizbank_views.public_irt_config),
    # 服務對服務：FastAPI 通知 Django 評估 AI 月預算（nginx 對 /adminapi/internal/ 一律拒絕，只有同機直連打得到）
    path('internal/ai-budget/enforce/', internal_views.ai_budget_enforce),
    path('internal/fastapi-rate-limit-rules/', internal_views.fastapi_rate_limit_rules),

    # P3 使用者與審核
    path('users/', user_views.user_list),
    path('users/<str:uid>/', user_views.user_detail),
    path('users/<str:uid>/role/', user_views.user_role),
    path('users/<str:uid>/profile/', user_views.user_profile),
    path('users/<str:uid>/password/', user_views.user_password),
    path('users/<str:uid>/suspend/', user_views.user_suspend),
    path('users/<str:uid>/unsuspend/', user_views.user_unsuspend),
    path('users/<str:uid>/force-logout/', user_views.user_force_logout),
    path('users/<str:uid>/export/', user_views.user_export),
    path('users/<str:uid>/delete/', user_views.user_delete),

    path('moderation/notes/', moderation_views.note_list),
    path('moderation/notes/<str:note_id>/toggle-deleted/', moderation_views.note_toggle_deleted),
    path('moderation/recordings/', moderation_views.recording_list),
    path('moderation/recordings/<str:tribe>/<str:recording_id>/approve/', moderation_views.recording_approve),
    path('moderation/recordings/<str:tribe>/<str:recording_id>/', moderation_views.recording_delete),

    path('reports/', moderation_views.report_list),
    path('reports/<str:report_id>/resolve/', moderation_views.report_resolve),
    path('reports/<str:report_id>/dismiss/', moderation_views.report_dismiss),

    path('review-queue/', review_queue_views.review_queue_list),

    # P4 辭典管理——詞條 CRUD（見 dictionary_write.py 的「整個詞條當一個
    # 聚合單位讀寫」設計；送審流程走 DictionaryRevision，不是 PendingRevision，
    # 見 dictionary_views.py 開頭說明）
    path('dictionary/words/', dictionary_views.word_list),
    path('dictionary/words/<str:word_id>/', dictionary_views.word_detail),
    path('dictionary/words/<str:word_id>/propose/', dictionary_views.word_propose),
    path('dictionary/words/<str:word_id>/delete-proposal/', dictionary_views.word_delete_proposal),
    path('dictionary/words/<str:word_id>/references/', dictionary_views.word_references),
    path('dictionary/revisions/<int:pk>/', dictionary_views.dictionary_revision_detail),
    path('dictionary/revisions/<int:pk>/submit/', dictionary_views.dictionary_revision_submit),
    path('dictionary/revisions/<int:pk>/withdraw/', dictionary_views.dictionary_revision_withdraw),
    path('dictionary/revisions/<int:pk>/approve/', dictionary_views.dictionary_revision_approve),
    path('dictionary/revisions/<int:pk>/reject/', dictionary_views.dictionary_revision_reject),
    path('dictionary/taxonomies/', dictionary_taxonomy_views.taxonomy_list),
    path('dictionary/taxonomies/<str:kind>/', dictionary_taxonomy_views.taxonomy_item_list),
    path('dictionary/taxonomies/<str:kind>/<int:pk>/', dictionary_taxonomy_views.taxonomy_item_detail),
    path('dictionary/taxonomies/<str:kind>/<int:pk>/merge/', dictionary_taxonomy_views.taxonomy_item_merge),

    # P4.3 語法管理——章節聚合讀寫，送審流程沿用 dictionary_views.py 的
    # dictionary_revision_*（target_kind='grammar_section'，見該檔案的
    # _APPLIERS/_TREE_GETTERS/_CACHE_SCOPES）。
    path('dictionary/grammar/sections/', dictionary_grammar_views.grammar_section_list),
    path('dictionary/grammar/sections/reorder/', dictionary_grammar_views.grammar_section_reorder),
    path('dictionary/grammar/sections/<int:section_id>/', dictionary_grammar_views.grammar_section_detail),
    path('dictionary/grammar/sections/<int:section_id>/propose/', dictionary_grammar_views.grammar_section_propose),
    path(
        'dictionary/grammar/sections/<int:section_id>/delete-proposal/',
        dictionary_grammar_views.grammar_section_delete_proposal,
    ),

    # P4.4 批次匯入／匯出精靈——DictionaryImportJob 走自己的狀態機
    # （見 dictionary_import_views.py 開頭說明），不是每筆詞條各自建一筆
    # DictionaryRevision。
    path('dictionary/import/', dictionary_import_views.import_job_list),
    path('dictionary/import/<int:pk>/', dictionary_import_views.import_job_detail),
    path('dictionary/import/<int:pk>/preflight/', dictionary_import_views.import_job_preflight),
    path(
        'dictionary/import/<int:pk>/auto-create-taxonomies/',
        dictionary_import_views.import_job_auto_create_taxonomies,
    ),
    path('dictionary/import/<int:pk>/submit/', dictionary_import_views.import_job_submit),
    path('dictionary/import/<int:pk>/withdraw/', dictionary_import_views.import_job_withdraw),
    path('dictionary/import/<int:pk>/approve/', dictionary_import_views.import_job_approve),
    path('dictionary/import/<int:pk>/reject/', dictionary_import_views.import_job_reject),
    path('dictionary/export/', dictionary_import_views.dictionary_export),

    # 並行項目：遊戲參數設定
    path('game-config/', game_config_views.game_config_admin),
    path('public/game-config/', game_config_views.public_game_config),

    # 並行項目：限流設定
    path('rate-limit-rules/', rate_limit_views.rate_limit_rule_list),
    path('rate-limit-rules/<int:pk>/', rate_limit_views.rate_limit_rule_detail),

    # 並行項目：功能開關
    path('feature-flags/', feature_flag_views.feature_flag_list),
    path('feature-flags/<int:pk>/', feature_flag_views.feature_flag_detail),

    # AI 助手用量與成本（唯讀彙總）
    path('ai-usage/', ai_usage_views.ai_usage_summary),

    # AI 助手使用者回饋（讚／倒讚）檢視與加入評測題組
    path('ai-feedback/', ai_feedback_views.ai_feedback_list),
    path('ai-feedback/<int:pk>/eval-candidate/', ai_feedback_views.ai_feedback_eval_candidate),

    # AI 助手設定（離題處理、開場白、建議問題、補充指示；版本化）與內容審核事件
    path('ai-assistant/settings/', ai_assistant_views.ai_assistant_settings),
    path('ai-assistant/settings/trial/', ai_assistant_views.ai_assistant_settings_trial),
    path('ai-assistant/settings/<int:pk>/rollback/', ai_assistant_views.ai_assistant_settings_rollback),
    path('ai-assistant/moderation/', ai_assistant_views.ai_moderation_list),

    # 並行項目：快取管理
    path('system/cache/', system_cache_views.system_cache_list),
    path('system/cache/clear-django/', system_cache_views.system_cache_clear_django),
    path('system/cache/clear-fastapi/', system_cache_views.system_cache_clear_fastapi),
    path('system/morphology-capabilities/', morphology_capability_views.morphology_capabilities),
    path('verification/status/', verification_views.verification_status),
    path('verification/items/', verification_views.verification_items),
    path('verification/items/<int:pk>/', verification_views.verification_item_detail),
    path('verification/items/<int:pk>/review/', verification_views.verification_item_review),
    path('verification/export/', verification_views.verification_export),
    path('verification/import/', verification_views.verification_import),

    # P5 數據分析
    path('public/events/', analytics_views.usage_event_create),
    path('analytics/dashboard/', analytics_views.dashboard_analytics),
    path('analytics/search/', analytics_views.search_analytics),
    path('analytics/quiz-quality/', analytics_views.quiz_quality_analytics),
    path('analytics/retention/', analytics_views.retention_analytics),
]
