"""AI 비서실 대시보드 Playwright 검증 (async API).

- 실제 파일(index.html/app.js/styles.css)을 그대로 임시 서버로 띄우고
- Google GIS와 Render API만 mock으로 대체해 로그인 화면·채팅방·회의 배지를 확인한다.
- 데스크톱 1280x800 / 모바일 390x844에서 오류 0건, 가로 넘침 0건을 검사하고
  screenshots/ai_office_web_desk.png, screenshots/ai_office_web_mobile.png에 저장한다.

실행: python3 tests/e2e_dashboard.py  (저장소 루트에서)
"""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import urllib.parse
from datetime import datetime, timezone
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOTS = os.environ.get("SHOTS_DIR") or os.path.join(os.path.dirname(ROOT), "screenshots")
MOCK_RELAY = "https://relay.example"

MUSE_TEXT = (
    "기획안을 정리했습니다. ① 전기요금 절감 체크리스트 ② 겨울철 난방기 안전 ③ 누전차단기 오해 바로잡기 "
    "순서로 가면 검색 유입이 넓어집니다. 첫 글은 표 1개와 사진 2장이면 충분해요."
)
PICKLE_TEXT = (
    "실행 가능합니다. ①은 사진 2장, ②는 표 1개, ③은 비교 도식 1장이 필요해요. "
    "글당 2시간이면 이번 주 안에 3개까지 올릴 수 있습니다."
)


def iso(offset: float = 0) -> str:
    return datetime.fromtimestamp(time.time() + offset, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class MockRelay:
    """릴레이 서버의 최소 동작(회의 턴 자동 진행 포함)을 흉내 낸다."""

    def __init__(self) -> None:
        self.items: list[dict] = []
        self.seq = 0
        self.reply_count = 0
        self.requests: list[str] = []

    def _id(self) -> str:
        self.seq += 1
        return f"mock{self.seq:04d}"

    def _reply_text(self, source: str) -> str:
        self.reply_count += 1
        base = PICKLE_TEXT if source == "pickle" else MUSE_TEXT
        return base if self.reply_count % 2 else base + " 다음 턴에서 이어서 다듬을게요."

    def create(self, payload: dict) -> dict:
        message = (payload.get("message") or "").strip()
        turns = int(payload.get("meeting_turns") or 1)
        if turns >= 2:
            item = {
                "id": self._id(),
                "message": f"[자동 회의 1/{turns}] 주제: {message}",
                "source": "agent-room",
                "status": "pending",
                "reply": None,
                "created_at": iso(),
                "replied_at": None,
                "acked": False,
                "meeting_id": "meeting-1",
                "topic": message,
                "turn_index": 1,
                "max_turns": turns,
                "turns_left": turns - 1,
            }
        else:
            item = {
                "id": self._id(),
                "message": message,
                "source": payload.get("source") or "web",
                "status": "pending",
                "reply": None,
                "created_at": iso(),
                "replied_at": None,
                "acked": False,
                "meeting_id": None,
                "topic": None,
                "turn_index": None,
                "max_turns": None,
                "turns_left": 0,
            }
        item["_at"] = time.time()
        self.items.append(item)
        return self.public(item)

    def public(self, item: dict) -> dict:
        return {k: v for k, v in item.items() if not k.startswith("_")}

    def advance(self) -> None:
        pending = next((i for i in self.items if i["status"] == "pending"), None)
        if not pending or time.time() - pending["_at"] < 0.35:
            return
        pending["status"] = "done"
        pending["reply"] = self._reply_text(pending["source"])
        pending["replied_at"] = iso()
        max_turns = pending.get("max_turns") or 0
        turn = pending.get("turn_index") or 0
        if max_turns >= 2 and 0 < turn < max_turns:
            next_turn = turn + 1
            source = "pickle" if pending["source"] in ("web", "agent-room") else "agent-room"
            speaker = "메타 뮤즈" if pending["source"] in ("web", "agent-room") else "피클 AI"
            new_item = {
                "id": self._id(),
                "message": (
                    f"[자동 회의 {next_turn}/{max_turns}] 주제: {pending['topic']}\n\n"
                    f"직전 답변({speaker}): \"{pending['reply'][:120]}\"\n\n"
                    "위 주제와 직전 답변을 이어받아 다음 단계를 제안해 주세요."
                ),
                "source": source,
                "status": "pending",
                "reply": None,
                "created_at": iso(),
                "replied_at": None,
                "acked": False,
                "meeting_id": pending["meeting_id"],
                "topic": pending["topic"],
                "turn_index": next_turn,
                "max_turns": max_turns,
                "turns_left": max_turns - next_turn,
            }
            new_item["_at"] = time.time()
            self.items.append(new_item)

    async def handle(self, route, request):
        parsed = urllib.parse.urlparse(request.url)
        path = parsed.path
        body = {}
        if request.post_data:
            try:
                body = json.loads(request.post_data)
            except json.JSONDecodeError:
                body = {}
        self.requests.append(f"{request.method} {path}")

        if path == "/api/auth/google":
            return await self._json(route, {"ok": True, "token": "mock-token", "email": "10k@example.com", "expires_at": int(time.time()) + 86400})
        if path == "/api/auth/session":
            return await self._json(route, {"ok": True, "email": "10k@example.com"})
        if path == "/api/muse-chat/send":
            item = self.create(body)
            return await self._json(route, {"ok": True, "item": item, "meeting_id": item.get("meeting_id"), "queued": 1})
        if path == "/api/agent-chat/feed":
            self.advance()
            return await self._json(route, {"ok": True, "count": len(self.items), "items": [self.public(i) for i in self.items]})
        if path == "/api/muse-chat/replies":
            self.advance()
            items = [self.public(i) for i in self.items if i["status"] == "done" and not i["acked"]]
            return await self._json(route, {"ok": True, "count": len(items), "items": items})
        if path == "/api/muse-chat/ack":
            ids = set(body.get("ids") or [])
            if body.get("id"):
                ids.add(body["id"])
            count = 0
            for item in self.items:
                if item["id"] in ids and not item["acked"]:
                    item["acked"] = True
                    count += 1
            return await self._json(route, {"ok": True, "acked": count})
        return await self._json(route, {"ok": False, "message": "not found"}, status=404)

    @staticmethod
    async def _json(route, payload, status=200):
        await route.fulfill(status=status, content_type="application/json; charset=utf-8", body=json.dumps(payload, ensure_ascii=False))


GIS_STUB = """
window.google = { accounts: { id: {
  initialize: function (config) { window.__gisConfig = config; },
  renderButton: function (el) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'gsi-stub';
    button.innerHTML = '<span class="g-logo">G</span> Google 계정으로 로그인';
    el.appendChild(button);
  },
  disableAutoSelect: function () {}
} } };
"""


def build_site() -> str:
    site = tempfile.mkdtemp(prefix="ai_office_web_")
    for name in ("index.html", "app.js", "styles.css"):
        shutil.copy(os.path.join(ROOT, name), os.path.join(site, name))
    config = (
        "window.AI_OFFICE_CONFIG = {\n"
        '  GOOGLE_CLIENT_ID: "test-client.apps.googleusercontent.com",\n'
        f'  RELAY_URL: "{MOCK_RELAY}",\n'
        "  POLL_OFFICE_MS: 1200,\n"
        "  POLL_ROOM_MS: 1200\n"
        "};\n"
    )
    with open(os.path.join(site, "config.js"), "w", encoding="utf-8") as handle:
        handle.write(config)
    return site


def start_server(site: str):
    handler = partial(SimpleHTTPRequestHandler, directory=site)
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, f"http://127.0.0.1:{httpd.server_address[1]}/index.html"


async def attach(page, mock: MockRelay) -> list[str]:
    errors: list[str] = []

    def on_console(message):
        if message.type == "error":
            errors.append(message.text)

    page.on("console", on_console)
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    await page.route("https://accounts.google.com/gsi/client", lambda route: route.fulfill(status=200, content_type="application/javascript", body=GIS_STUB))
    await page.route(f"{MOCK_RELAY}/**", mock.handle)
    return errors


async def seed_session(page) -> None:
    await page.evaluate(
        "() => sessionStorage.setItem('aioffice_session', JSON.stringify({token: 'mock-token', email: '10k@example.com'}))"
    )
    await page.reload(wait_until="domcontentloaded")


async def no_overflow(page, label: str) -> None:
    overflow = await page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
    assert overflow <= 1, f"{label}: 가로 넘침 {overflow}px"


async def run_desktop(browser, url: str, mock: MockRelay) -> list[str]:
    context = await browser.new_context(viewport={"width": 1280, "height": 800}, device_scale_factor=1, locale="ko-KR")
    page = await context.new_page()
    page.set_default_timeout(20000)
    errors = await attach(page, mock)

    await page.goto(url, wait_until="domcontentloaded")
    await page.wait_for_selector("#login-view", state="visible")
    await page.wait_for_selector(".gsi-stub", timeout=8000)
    assert await page.is_visible("text=허용된 Google 계정만"), "로그인 안내 문구 누락"
    await page.screenshot(path=os.path.join(SHOTS, "ai_office_web_login.png"))

    await seed_session(page)
    await page.wait_for_selector("#app-view", state="visible")
    assert await page.is_visible("text=10k@example.com"), "로그인한 이메일 표시 누락"

    # 탭1: 지시 → 답변 (폴링 + ack)
    await page.fill("#office-input", "이번 주 블로그 글 3개 주제를 정해 줘")
    await page.click("#office-send")
    await page.wait_for_selector("#office-log .bubble.me", timeout=8000)
    await page.wait_for_selector("#office-log .bubble.mint:not(.typing)", timeout=15000)
    assert "이번 주 블로그 글 3개" in await page.inner_text("#office-log .bubble.me")
    assert "실행 가능합니다" in await page.inner_text("#office-log .bubble.mint:not(.typing)")
    assert "POST /api/muse-chat/ack" in mock.requests, "화면 표시 후 ack가 호출되지 않음"
    await page.screenshot(path=os.path.join(SHOTS, "ai_office_web_office.png"))

    # 탭2: 자동 회의 4턴
    await page.click('.tab[data-tab="room"]')
    await page.wait_for_selector("#tab-room", state="visible")
    await page.click('#mode-toggle .seg[data-mode="meeting"]')
    await page.wait_for_selector("#turn-pills", state="visible")
    assert await page.inner_text("#turn-pills .pill.active") == "4턴", "기본 4턴이 선택되지 않음"
    assert "4턴" in await page.inner_text("#mode-hint")

    await page.fill("#room-input", "12월 블로그 글 3개 기획")
    await page.click("#room-send")
    await page.wait_for_selector(".meeting-divider", timeout=8000)
    await page.wait_for_selector(".relay-badge", timeout=20000)
    await page.wait_for_selector(".meeting-end", timeout=30000)

    assert await page.locator(".bubble.mint").count() >= 2, "피클 AI 말풍선 부족"
    assert await page.locator(".bubble.lavender").count() >= 2, "메타 뮤즈 말풍선 부족"
    assert await page.locator(".relay-badge").count() >= 3, "회의 중계 배지 부족"
    badges = await page.locator(".relay-badge").all_inner_texts()
    assert any("회의 2/4" in text for text in badges), badges
    assert await page.locator(".chip.turn").count() >= 4, "회의 n/N 배지 부족"
    assert (await page.inner_text(".meeting-end")).startswith("✅ 회의 종료")

    await no_overflow(page, "desktop")
    await page.evaluate(
        """() => {
          const log = document.getElementById('feed-log');
          const divider = log.querySelector('.meeting-divider');
          if (divider) {
            log.scrollTop = divider.getBoundingClientRect().top - log.getBoundingClientRect().top + log.scrollTop - 8;
          }
        }"""
    )
    await page.screenshot(path=os.path.join(SHOTS, "ai_office_web_desk.png"))

    await context.close()
    return errors


async def run_mobile(browser, url: str, mock: MockRelay) -> list[str]:
    context = await browser.new_context(
        viewport={"width": 390, "height": 844},
        device_scale_factor=2,
        is_mobile=True,
        has_touch=True,
        locale="ko-KR",
    )
    page = await context.new_page()
    page.set_default_timeout(20000)
    errors = await attach(page, mock)

    await page.goto(url, wait_until="domcontentloaded")
    await page.wait_for_selector(".gsi-stub", timeout=8000)
    await seed_session(page)
    await page.wait_for_selector("#app-view", state="visible")

    await page.click('.tab[data-tab="room"]')
    await page.click('#mode-toggle .seg[data-mode="meeting"]')
    await page.click('#turn-pills .pill[data-turns="6"]')
    assert await page.inner_text("#turn-pills .pill.active") == "6턴"
    assert "6턴" in await page.inner_text("#mode-hint")

    await page.fill("#room-input", "12월 블로그 글 3개 기획")
    await page.click("#room-send")
    await page.wait_for_selector(".meeting-divider", timeout=8000)
    await page.wait_for_selector(".meeting-end", timeout=45000)
    assert await page.locator(".relay-badge").count() >= 5, "6턴 회의 중계 배지 부족"

    await no_overflow(page, "mobile")
    await page.evaluate("() => { document.getElementById('feed-log').scrollTop = 0; }")
    await page.screenshot(path=os.path.join(SHOTS, "ai_office_web_mobile.png"))
    await context.close()
    return errors


async def main() -> int:
    os.makedirs(SHOTS, exist_ok=True)
    site = build_site()
    httpd, url = start_server(site)
    errors: list[str] = []
    try:
        async with async_playwright() as playwright:
            browser = await playwright.chromium.launch(args=["--disable-gpu", "--disable-dev-shm-usage"])
            try:
                errors += await run_desktop(browser, url, MockRelay())
                errors += await run_mobile(browser, url, MockRelay())
            finally:
                await browser.close()
    finally:
        httpd.shutdown()

    if errors:
        print("콘솔 오류:")
        for error in errors:
            print(" -", error)
        return 1
    print("✓ 데스크톱 1280x800 / 모바일 390x844 · 콘솔 오류 0건 · 가로 넘침 0건")
    print("✓ screenshots/ai_office_web_desk.png")
    print("✓ screenshots/ai_office_web_mobile.png")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
