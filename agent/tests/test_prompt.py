"""The system prompt's guardrail rules and the urgent-symptoms block."""

from eye_agent.models import TurnContext
from eye_agent.prompt import build_system_prompt


def context(**overrides) -> TurnContext:
    values = {
        "clinicName": "Eye Clinic",
        "clinicTimezone": "Asia/Karachi",
        "today": "2030-01-07",
        "weekday": "Monday",
        "viewerTimezone": "Asia/Karachi",
        "loggedIn": True,
    }
    values.update(overrides)
    return TurnContext.model_validate(values)


def test_urgent_block_only_when_the_api_says_so():
    calm = build_system_prompt(context())
    urgent = build_system_prompt(context(urgentSymptoms=True))

    assert "URGENT SYMPTOMS were mentioned" not in calm
    assert "URGENT SYMPTOMS were mentioned" in urgent
    assert "emergency department now" in urgent
    assert "staff have been told" in urgent


def test_urgent_flag_defaults_to_false_for_older_callers():
    assert context().urgent_symptoms is False
    assert context().stalled is False


def test_stalled_block_only_when_the_api_says_so():
    assert "WITHOUT PROGRESS" not in build_system_prompt(context())
    stalled = build_system_prompt(context(stalled=True))
    assert "WITHOUT PROGRESS" in stalled
    assert "sum up where things stand" in stalled
    assert "call back" in stalled


def test_guardrail_rules_are_in_the_prompt():
    prompt = build_system_prompt(context())

    assert "ONLY EYE CARE" in prompt
    assert "book only the eye part" in prompt
    assert "request_callback" in prompt
    assert "suggest_callback" in prompt
    assert "Patients can't book urgent visits" in prompt
    assert "no priority" in prompt
    # The old rule sent patients to an urgent slot they can no longer book.
    assert "earliest URGENT_VISIT" not in prompt
    # Times are tappable buttons on the page: no bulleted lists of them.
    assert "never as a bulleted list" in prompt


def test_rules_added_after_the_qwen_eval_run():
    prompt = build_system_prompt(context())
    # It moved an existing appointment to make room for a new one, unasked.
    assert "Never move or cancel it in the same reply" in prompt
    # The call back offer was lost inside a long paragraph.
    assert "UPSET PATIENT: " in prompt


def test_each_weekday_appears_once_per_week_list():
    # One 14-day list had two Fridays in it, and Qwen moved a visit to the second.
    prompt = build_system_prompt(context())  # Monday 2030-01-07
    lines = {line.split(":")[0]: line for line in prompt.splitlines() if line.startswith("THE ")}
    assert "Fri 2030-01-11" in lines["THE NEXT 7 DAYS"] and "2030-01-18" not in lines["THE NEXT 7 DAYS"]
    assert lines["THE NEXT 7 DAYS"].count(",") == lines["THE WEEK AFTER THAT"].count(",") == 6
    assert "Fri 2030-01-18" in lines["THE WEEK AFTER THAT"]


def test_an_urgent_visit_request_waits_for_an_answer():
    assert "Don't book another type in its place" in build_system_prompt(context())


def test_prompt_asks_for_light_formatting_only():
    # The web renders light markdown (bold, lists); headings and tables would look heavy.
    assert "No headings, no tables." in build_system_prompt(context())


def test_style_short_sentences_and_no_long_dashes():
    prompt = build_system_prompt(context())
    assert "Use short sentences" in prompt
    assert "Never use a long dash" in prompt
    # The model copies the style it reads, so the prompt itself has none either.
    assert "\u2014" not in prompt
    assert "\u2013" not in prompt


def test_guests_are_told_about_the_buttons_the_page_shows():
    guest = build_system_prompt(context(loggedIn=False))
    assert "Log in and Sign up buttons" in guest
    assert "a guest's tap opens the booking page" in guest


def test_care_plan_rule_points_to_the_card_and_never_repeats_it():
    prompt = build_system_prompt(context())

    assert "get_my_care_plan" in prompt
    assert "Never name, repeat, summarise or explain an item or a direction" in prompt
    assert "never suggest a different product, a swap or a dose" in prompt
    assert "If there is no plan, or they want something different" in prompt
