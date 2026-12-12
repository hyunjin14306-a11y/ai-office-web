# AI 비서실 대시보드 (ai-office-web)

피클 AI · 메타 뮤즈와 같은 방에서 일하는 **Public** 정적 대시보드입니다. (GitHub Pages)
릴레이 서버(`ai-office-relay`, Private)와 Google 로그인으로 연결됩니다.

- `index.html` · `app.js` · `styles.css` — 화면 전체
- `config.js` — **공개 값만** 넣는 설정 파일 (비밀값 금지)
- `tests/e2e_dashboard.py` — Playwright 검증(데스크톱 1280×800 / 모바일 390×844)

## 화면

1. **비서실 지시** — 대상(피클 AI / 메타 뮤즈) 선택 → 1회 질문, 25초 폴링, 화면에 뜨면 즉시 `ack`
2. **에이전트 채팅방** — 28초마다 `/api/agent-chat/feed` 동기화, 말풍선 대화, `정리 · 되돌리기`는 화면에서만

3인 구분: 나(오른쪽 노랑 `#FEE500`) · 피클 AI(왼쪽 민트) · 메타 뮤즈(왼쪽 연보라).
자동 회의는 첫 턴 주제만 노란 말풍선으로 보이고, 2턴부터는 `🤝 회의 2/4 · 피클AI에게 전달 중` 한 줄 배지로 이어집니다.

## 설정 (`config.js`)

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "123456789012-xxxx.apps.googleusercontent.com",
  RELAY_URL: "https://ai-office-relay.onrender.com",
  POLL_OFFICE_MS: 25000,
  POLL_ROOM_MS: 28000
};
```

- `GOOGLE_CLIENT_ID`: Google Cloud → 사용자 인증 정보 → OAuth 클라이언트 ID(**웹 애플리케이션**).
  승인된 JavaScript 원본에 `https://<아이디>.github.io`를 넣습니다.
- `RELAY_URL`: Render 릴레이 주소(끝 `/` 없이).
- 이 파일에는 **어떤 비밀값도 넣지 마세요.** 저장소가 공개이고 Pages로 그대로 배포됩니다.
  공용 키(`RELAY_SHARED_KEY`)는 브라우저가 아니라 릴레이와 에이전트에만 있습니다.

## GitHub Pages 배포

1. 이 저장소 → **Settings → Pages**
2. Source: **Deploy from a branch** → Branch: `main` / **/(root)** → Save
3. 1~2분 뒤 `https://<아이디>.github.io/ai-office-web/` 접속
4. 릴레이의 `ALLOWED_ORIGINS`에 `https://<아이디>.github.io`가 들어 있어야 로그인 응답이 브라우저에서 허용됩니다.

## 로그인

- Google Identity Services(ID 토큰) → `POST /api/auth/google` → 24시간 세션 토큰
- 세션 토큰은 `sessionStorage`에만 저장(탭을 닫으면 사라짐), 새로고침 때 `/api/auth/session`으로 확인
- `401`이 오면 즉시 로그아웃 화면으로 돌아갑니다

## 검증

```bash
pip install playwright
python -m playwright install chromium
python tests/e2e_dashboard.py
```

- Google 스크립트와 릴레이 API만 mock으로 바꾸고, 실제 `index.html`·`app.js`·`styles.css`를 그대로 띄웁니다.
- 검사 항목: 로그인 화면, 말풍선 3인 구분, 회의 배지(`회의 n/N`·중계 배지·종료), ack 호출,
  콘솔 오류 0건, 가로 넘침 0건
- 스크린샷: `../screenshots/ai_office_web_desk.png`, `../screenshots/ai_office_web_mobile.png`
  (`SHOTS_DIR` 환경변수로 위치 변경 가능)
