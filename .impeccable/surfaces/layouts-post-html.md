---
version: 1
slug: "layouts-post-html"
primary_target: "_layouts/post.html"
related_targets: ["index.html","archive.html","tags.html","about.html"]
---

# Surface brief: 블로그 전체 리디자인 — 시각표

## Scope and mode
- Surfaces: post (`_layouts/post.html`), home (`index.html`), archive, tags, about, plus shared chrome (nav, search, footer, 404). Mode: **Read** for all.
- Audience/job: 검색으로 글 하나에 도착한 실무 백엔드 개발자 + 다시 찾아보는 운영자. 답을 빨리 이해하고, 시리즈 안 위치를 알고, 주제 관련 글로 이어간다.
- Build path: code-led (no image generation).

## Confirmed decisions
- 글 끝 다음 행동은 **관련 글(주제 기반) 2~3편 하나만**. 본문 내 관련 포스트 목록, 시리즈 박스 중복, 시간순 PREV/NEXT, FEATURED TAGS, **공유 버튼 제거**.
- **PWA 제거**: service worker, offline page, manifest, SW snackbar 제거 (기존 설치 사용자를 위해 SW unregister/kill-switch 처리).
- 본문 폰트 **Pretendard**(서브셋, 자체 호스팅 또는 jsDelivr 고정 버전). 모노는 코드·작은 라벨 전용.
- 다크/라이트 테마 유지. UI 문구 한국어 통일. ko/en/ja About 유지. Jekyll + GitHub Pages 유지.
- 노선색 9개(카테고리): 빌드에서 양 테마 대비(텍스트로 쓰지 않음, 비텍스트 3:1 이상) 기준으로 정하고 시안으로 확인받는다.
- Anti-goals: 터미널 코스튬(트래픽라이트, $ whoami, git log, 블링크 커서), 틀에 박힌 템플릿(Medium/velog 카드 목록), side-tab 스트라이프, 보라 accent, 바운스 이징.

## Must carry from harden/audit (structural, re-implement in new markup)
- 검색: `<dialog>` + showModal(포커스 트랩, 닫힘 시 Tab 불가, 닫으면 포커스 복귀), 닫기 버튼 ≥24px.
- 모바일 메뉴 닫힘 상태 inert.
- 단축키 가드(isPageTarget) 유지, 넘치는 표·pre region 처리(initScrollRegions) 유지.
- 헤딩 계층 순차(404 h1 포함), 텍스트 ≥12px, 대비 AA(텍스트 4.5:1), accent 위 텍스트는 --text-on-accent.
- reduced-motion: 전역 0.01ms kill 대신 의도된 대안.
- 태그 id는 한글 태그도 비지 않게(slugify가 한글을 지우는 문제 대비).
- 시리즈 없는 글: 노선 띠 없이 카테고리 표시만, 레이아웃 무너지지 않음. 노선 길이 2~15+역.

## Direction contract
THESIS: 블로그 전체를 한 권의 인쇄 시각표처럼 읽는다 — 시리즈는 노선, 글은 정차역, 카테고리는 노선색. 개발 블로그의 기본값(터미널 코스튬, 썸네일 카드 피드)을 거부하고, 지식의 구조 자체를 탐색 장치로 쓴다.
OWN-WORLD: 시각표 책자의 종이 흰 바탕(라이트)과 야간 운행표의 깊은 잉크 바탕(다크), 검은 잉크 텍스트, 가는 괘선과 굵은 머리 괘선, tabular figures. 노선색 9개는 띠·정차역 점·노선 마크에만 쓰고 본문·배경은 중립. 노선 다이어그램(세로 선 + 원형 역, 현재 역 채움)이 유일한 시그니처. Pretendard 본문, 모노는 날짜·역 번호·코드.
STORY: 독자는 도착하자마자 이 글이 어느 노선의 몇 번째 역인지 안다 → 막힘 없이 본문을 읽는다 → 표와 코드는 운행표처럼 정확하게 읽힌다 → 끝에서 같은 주제의 관련 글 2~3편으로 갈아탄다. 홈과 아카이브에서는 노선 색인과 운행표로 다시 찾는다.
FIRST VIEWPORT: 포스트 — 상단 얇은 내비, 그 아래 전폭 러닝헤드 띠 `PostgreSQL 마스터 선 · 9역 중 3`(노선색 굵은 선). 왼쪽 여백(데스크톱)에 세로 노선과 정차역 9개, 현재 역 채움·역명 툴팁/라벨. 가운데 제목·리드·메타(날짜·읽는 시간·카테고리 노선 마크)와 본문 칼럼(약 68자, 17px, 1.8). 오른쪽 목차. 모바일은 노선이 러닝헤드 아래 가로 띠로 접힘. 홈 — 이름과 한 줄 소개(작게), 그 아래 노선 색인(시리즈별 노선색·역 수·최신 역)이 첫 화면의 주인, 이어서 최신 글 운행표 행.
FORM: 인쇄 철도 시각표(운행표 + 역 색인), grounded list position 6. seed:e83d33dfd6f3ba79
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Open decisions (builder must not invent)
- 노선색 9개 실제 값 → 시안으로 사용자 확인.
