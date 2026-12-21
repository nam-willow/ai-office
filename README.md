# AI 오피스

Claude·ChatGPT·Gemini를 한 팀으로 묶어 일을 시키는 가상 사무실이다. 일을 적으면 팀장 AI(듀엣)가 쪼개서 각 AI에게 나눠 주고, 결과를 모아 최종본으로 올린다.

## 왜 만들었나

- AI 구독을 여러 개 쓰는데, 같은 질문을 창마다 따로 묻고 답을 직접 합치는 게 번거로웠다.
- AI마다 잘하는 일이 다르다. 글은 Claude, 빠른 초안과 표는 ChatGPT, 최신 정보 조사는 Gemini에게 맡기고 싶었다.
- API 요금을 따로 내지 않고, 이미 결제한 구독(각 회사 공식 CLI 로그인)만으로 돌리고 싶었다.

## 시작하기

Windows + PowerShell 기준이다. AI는 **내 PC에 로그인한 내 구독 계정**으로만 돈다.

1. **Node.js 18 이상**을 설치한다. 다른 설치는 필요 없다. PowerShell에서 아래 한 줄을 실행하거나, https://nodejs.org 에서 **LTS** 설치 파일을 받아 기본값으로 설치한다.

   ```powershell
   winget install OpenJS.NodeJS.LTS
   ```

   설치가 끝나면 PowerShell을 **새로 열고** 버전이 나오는지 확인한다. 이미 설치돼 있으면 이 단계는 건너뛴다.

   ```powershell
   node --version
   ```

2. **모의 실행으로 화면부터 본다.** AI를 부르지 않아 사용량이 들지 않는다.

   ```powershell
   node server.js --mock --port 3940
   ```

   브라우저에서 http://localhost:3940 을 연다.

3. **Claude Code를 설치하고 로그인한다.** 팀장 듀엣이 쓰므로 꼭 필요하다.

   ```powershell
   npm install -g @anthropic-ai/claude-code
   claude
   ```

   ChatGPT(Codex)·Gemini(Antigravity)는 선택이다. 없으면 클로드가 대신 맡는다. 쓰려면 `npm install -g @openai/codex` 후 `codex login --device-auth`, Antigravity는 공식 안내대로 설치 후 `agy login --no-browser`.

4. **실제로 실행한다.**

   ```powershell
   node server.js
   ```

   http://localhost:3939 을 열고 왼쪽 아래 **연결 테스트**를 누른다. 멤버마다 자기소개가 오면 준비 끝이다.

## 쓰는 법

- **업무 지시**: 할 일을 적으면 듀엣이 나눠 맡기고, 끝나면 **대표실**에 결재를 올린다. 승인하면 **결과물** 탭에 저장되고, 반려 사유를 적으면 고쳐서 다시 올린다.
- **토론 모드**: 주제를 던지면 AI들이 입장을 나눠 두 번 주고받고, 듀엣이 결론을 낸다.
- **@이름**: `@제미나이 ...`처럼 쓰면 그 멤버만 답한다.
- 예약·구매·발송처럼 되돌리기 어려운 일은 실행 전에 🔒 **[진행]/[취소]** 승인을 기다린다.

멤버 이름·역할·강점은 `members.json`에서 바꾼다. 빼고 싶은 멤버는 `"enabled": false`로 둔다.

## 피클·뮤즈 앱 연결 (선택)

피클·뮤즈 같은 개인비서 앱은 서버가 부르지 않고, 초대 링크로 찾아와 일을 받아 간다.

1. [cloudflared](https://github.com/cloudflare/cloudflared)를 설치하고 `powershell -ExecutionPolicy Bypass -File .\start.ps1`로 켠다. 외부 접속 주소가 자동으로 잡힌다(켤 때마다 바뀜).
2. 화면의 **✉️ AI 초대** → 안내문 복사 → 앱에 붙여넣기.

외부에서는 비밀 열쇠가 든 `/agent/<열쇠>/` 경로만 열린다. 열쇠가 새면 `data/room-key.txt`를 지우고 다시 켠다.

## 알아 둘 것

- 대화 기록은 `data/`, 결과물은 `outputs/`에 쌓인다. 둘 다 git에 올라가지 않는다.
- 모의 실행 기록은 `data-mock/`, `outputs-mock/`에 따로 쌓인다.
- `projects.json`은 만든 사람의 채용공고 자동화 웹앱을 채팅에서 실행하는 개인 설정이다. 없어도 나머지 기능은 그대로 돈다.
