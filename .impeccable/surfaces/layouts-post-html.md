---
version: 1
slug: "layouts-post-html"
primary_target: "_layouts/post.html"
related_targets: ["index.html","archive.html","tags.html","about.html"]
---

# Surface brief: 블로그 전체 리디자인 2 — 릴리스 노트(Changelog)

## Scope and mode
- Surfaces: all (post, home, archive, tags, categories, series, about ko/en/ja, projects, 404, private lock template, nav, search dialog, footer). Mode: **Read**.
- Replaces the "시각표" world (old look = anti-reference). Keep all content, function, structure and the harden/a11y behaviour: series/stop data (series_order, rails' data), related-posts logic, archive filter, tags hash behaviour, search <dialog>, shortcuts incl. hidden `g p`, PWA kill-switch, StatiCrypt template (restyle it too), self-hosted DooDoo Text font, dark/light themes, Korean UI copy.
- User refs (craft bar, not world): Vercel / Linear, and developer personal blogs (Josh Comeau, Lee Robinson, Dan Abramov). User wants "모던 + 개발자 느낌".
- Build path: code-led (no image generation).

## Constraints / anti-goals
- Anti: print-timetable look (rails as railway lines, running-head bands, ruled print cards), terminal costume (traffic lights, $ prompts, blinking cursor), cookie-cutter card feed, purple-gradient AI look, heavy glow/glassmorphism, neon.
- Must keep: light AND dark (dark-first feel, OS default + toggle), AA contrast, ≥12px, reduced-motion respected, no page-level overflow at 320px, reading column ~68ch/17px.

## Direction contract
THESIS: 블로그는 내 지식의 변경 기록(changelog)이다 — 글은 날짜가 찍힌 릴리스 항목, 시리즈는 릴리스 라인, 세로 날짜 레일이 탐색 축. 인쇄 시각표·카드 피드·터미널 코스튬을 거부하고, Linear/Vercel 변경 기록 페이지의 정밀함으로 기술 글을 담는다.
OWN-WORLD: 다크 우선 — 거의 검정에 가까운 중성 바탕(#08090a 계열)과 밝은 중성(#fafafa 계열) 라이트, 본문 거의 흰색/거의 검정, 보조 텍스트 차분한 회색, 강조색은 하나(차가운 파랑-인디고 계열)를 링크·포커스·현재 위치에만 아껴 씀. 1px 헤어라인 경계, 다크에서만 아주 미세한 상단 하이라이트 그라디언트 테두리(유리·네온 금지). 제목은 DooDoo Text를 굵고 자간 좁게, 날짜·버전 태그·코드는 JetBrains Mono. 카테고리 색은 태그 앞 6px 점으로만 남는다. 시그니처: 세로 날짜 레일 + 버전 태그 칩("PostgreSQL 마스터 · #4/9").
STORY: 독자는 글 머리에서 날짜와 "어느 릴리스 라인의 몇 번째 항목인지"를 한눈에 안다 → 차분한 본문 칼럼을 막힘 없이 읽는다 → 코드·표는 선명하고 정밀하다 → 끝에서 관련 항목으로 이어간다. 홈과 아카이브는 날짜 레일 위의 변경 기록 피드로 다시 찾는다.
FIRST VIEWPORT: 포스트 — 얇은 상단 바(워드마크, 내비, `/` 검색 버튼, 테마), 그 아래 모노 날짜 + 버전 태그 칩 + 읽기 시간, 크고 자간 좁은 제목, 리드, 본문 칼럼(~68ch); 데스크톱 오른쪽에 목차, 같은 라인의 다른 항목은 제목 위 칩/작은 항목 목록으로(레일식 철도선 금지). 홈 — 이름과 한 줄 소개는 작게, 첫 화면의 주인은 세로 날짜 레일 위 최신 항목 피드(날짜 · 태그 칩 · 제목 · 요약), 그 위/옆에 릴리스 라인(시리즈) 색인.
FORM: 릴리스 노트(Changelog), 자체 후보 1순위(사용자가 배정 카드 대신 선택한 IMPECCABLE'S PICK). seed:b2667fbfef79ab64
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Open decisions
- 정확한 강조색 값과 다크/라이트 중성 램프 → 1단계 시안으로 사용자 확인.
