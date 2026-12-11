---
name: DooDoo IT Blog
description: 블로그는 내 지식의 변경 기록이다. 글은 날짜가 찍힌 릴리스 항목, 시리즈는 릴리스 라인, 세로 날짜 레일이 탐색 축.
colors:
  ground: "#fafafa"
  surface: "#f4f4f5"
  surface-2: "#ececee"
  ink: "#0b0c0e"
  ink-2: "#3d4049"
  ink-muted: "#62666f"
  rule: "#e4e4e7"
  rule-strong: "#c7c8ce"
  accent: "#3150d4"
  accent-hover: "#2340b4"
  text-on-accent: "#ffffff"
  notice-warn: "#9a3d10"
  ground-dark: "#08090a"
  surface-dark: "#0f1012"
  surface-2-dark: "#17181b"
  ink-dark: "#ededef"
  ink-2-dark: "#b4b6bd"
  ink-muted-dark: "#8b8f99"
  rule-dark: "#202125"
  rule-strong-dark: "#34363c"
  raise-top-dark: "rgba(255, 255, 255, 0.16)"
  accent-dark: "#8ea6ff"
  accent-hover-dark: "#b3c3ff"
  text-on-accent-dark: "#08090a"
  notice-warn-dark: "#f0a47c"
  cat-jvm: "#d56255"
  cat-algorithm: "#b88422"
  cat-spring: "#378c4f"
  cat-database: "#249a9d"
  cat-react: "#2f77a2"
  cat-infra: "#405fd4"
  cat-kotlin: "#9c58c4"
  cat-system-design: "#ce5c8b"
  cat-cs: "#916138"
  cat-rust: "#787b24"
  syn-comment: "#62666f"
  syn-keyword: "#c0245a"
  syn-string: "#1f7a45"
  syn-number: "#8a5a00"
  syn-entity: "#1f5fbf"
  syn-tag: "#b3401a"
  syn-attr: "#7a3fbf"
  syn-comment-dark: "#8b8f99"
  syn-keyword-dark: "#ff8fb1"
  syn-string-dark: "#8fd9a8"
  syn-number-dark: "#f5c56b"
  syn-entity-dark: "#8ec7ff"
  syn-tag-dark: "#ff9e7a"
  syn-attr-dark: "#c9a6ff"
  print-paper: "#ffffff"
  print-ink: "#000000"
  print-ink-2: "#222222"
  print-ink-muted: "#4a4a4f"
typography:
  display:
    fontFamily: "DooDoo Text, -apple-system, BlinkMacSystemFont, Apple SD Gothic Neo, Malgun Gothic, system-ui, sans-serif"
    fontSize: "clamp(2rem, 1.35rem + 2.4vw, 3rem)"
    fontWeight: 760
    lineHeight: 1.2
    letterSpacing: "-0.035em"
  headline:
    fontFamily: "DooDoo Text, system-ui, sans-serif"
    fontSize: "clamp(1.4375rem, 1.25rem + 0.7vw, 1.75rem)"
    fontWeight: 720
    lineHeight: 1.3
    letterSpacing: "-0.028em"
  title:
    fontFamily: "DooDoo Text, system-ui, sans-serif"
    fontSize: "20px"
    fontWeight: 700
    lineHeight: 1.4
    letterSpacing: "-0.025em"
  lead:
    fontFamily: "DooDoo Text, system-ui, sans-serif"
    fontSize: "19px"
    fontWeight: 400
    lineHeight: 1.6
    letterSpacing: "-0.005em"
  body:
    fontFamily: "DooDoo Text, system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 400
    lineHeight: 1.8
  ui:
    fontFamily: "DooDoo Text, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.3
  label:
    fontFamily: "JetBrains Mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.3
    letterSpacing: "0em"
    fontFeature: "tnum"
  code:
    fontFamily: "JetBrains Mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.7
rounded:
  sm: "4px"
  md: "6px"
  lg: "10px"
  full: "50%"
spacing:
  gutter-phone: "16px"
  gutter: "24px"
  nav-height: "56px"
  column: "68ch"
  section: "40px"
  page-bottom: "112px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ground}"
    rounded: "{rounded.md}"
    padding: "0 16px"
    height: "40px"
  button-primary-hover:
    backgroundColor: "{colors.ink-2}"
    textColor: "{colors.ground}"
  button-quiet:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "0 16px"
    height: "40px"
  button-quiet-hover:
    backgroundColor: "{colors.surface}"
  icon-button:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.ink-2}"
    rounded: "{rounded.md}"
    padding: "0 10px"
    height: "34px"
  tag:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.ink-2}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    padding: "0 9px"
    height: "26px"
  tag-version:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    padding: "0 9px"
    height: "26px"
  chip:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.ink-2}"
    typography: "{typography.ui}"
    rounded: "{rounded.md}"
    padding: "0 12px"
    height: "32px"
  chip-pressed:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ground}"
  nav-link:
    textColor: "{colors.ink-2}"
    rounded: "{rounded.md}"
    padding: "6px 10px"
  nav-link-current:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.ink}"
  code-frame:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.code}"
    rounded: "{rounded.lg}"
    padding: "14px 18px 16px"
  callout:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    padding: "14px 20px 16px"
  search-field:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "0 14px"
    height: "46px"
  dialog:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    width: "min(720px, calc(100vw - 32px))"
---

# Design System: DooDoo IT Blog

## Overview

**Creative North Star: "릴리스 노트 (The Changelog)"**

The blog reads as a precise changelog of what its author has learned. Every post is a dated release entry, every series is a release line with a numbered position (`PostgreSQL 마스터 · #4/9`), and a vertical date rail is the way back into the archive. The craft bar is the changelog pages of Linear and Vercel: near-black or near-white neutral grounds, 1px hairlines doing all the structural work, one cool blue-indigo accent kept for what is interactive or current, and monospace reserved for data (dates, counts, version tags, code).

Density is calm in the reading column (68ch, 17px on 1.8) and precise in the frame around it: meta row, tag chips, same-series list, table of contents, code headers. Dark is the first-class reading mode, built as its own palette with a single faint top highlight on raised boxes. Light is a separate near-white palette, not an inversion. This world replaced the previous "시각표" (printed railway timetable) world. Railway-line rails, running-head bands and ruled print cards are retired, as are terminal costume, card feeds, purple gradients, glow and glass.

**Key Characteristics:**
- Neutral grounds (#08090a dark / #fafafa light) with three raised steps and two hairline weights.
- One accent, used for links, focus rings and "current" markers only.
- Neutral ink-filled primary actions; pressed and current chips fill with ink, not accent.
- Category colour survives only as 6px dots (and the 9px ring nodes on the date rail).
- Bold, tightly tracked DooDoo Text headings; JetBrains Mono for dates, chips, counts and code.
- Signature pair: the vertical date rail feed and the version-tag chip.

## Colors

A dark-first neutral system with one cool accent; everything else is ink, hairline and a few raised greys.

### Primary
- **Signal Indigo** (accent / accent-dark): links, the 2px focus ring, the current TOC dot, the current same-series number, the current pager page border, the reading-progress bar and the skip link. Hover deepens in light (accent-hover) and brightens in dark (accent-hover-dark). Link underlines inside posts sit at 45% of the accent and go solid on hover.
- **Text on Accent** (text-on-accent / text-on-accent-dark): the only text allowed on an accent fill (skip link); white in light, ground-black in dark.

### Neutral
- **Ground** (ground / ground-dark): the page, the sticky nav, the footer, and the base of chips, tags and quiet buttons.
- **Surface** (surface / surface-dark): raised boxes: code frames, callouts, inline code, table header rows, the version tag, dialogs, the back-to-top button.
- **Surface 2** (surface-2 / surface-2-dark): hover and pressed fills: current nav link, current same-series entry, search-result hover, highlighted code line.
- **Ink** (ink / ink-dark): body text and headings, and the fill of primary buttons and pressed chips.
- **Ink 2** (ink-2 / ink-2-dark): leads, summaries, secondary labels, nav links at rest, quote text.
- **Ink Muted** (ink-muted / ink-muted-dark): dates, counts, read time, captions, TOC at rest, line numbers. It clears 4.5:1 on every surface in both themes.
- **Rule** (rule / rule-dark): every 1px hairline: section-head underlines, row separators, table and code frames, chip borders.
- **Rule Strong** (rule-strong / rule-strong-dark): hover borders, the date rail line, the quiet-button border, the search field border, the plain-quote indent.
- **Notice Warn** (notice-warn / notice-warn-dark): label and tinted border of 경고/주의 callouts and the lock screen's error state. Never a fill.

### Tertiary
- **Category Dots** (cat-jvm … cat-rust): ten mid-tone hues, each ≥3:1 on ground and surface in both themes. Uncategorised entries fall back to ink-muted.
- **Syntax** (syn-* / syn-*-dark): keyword, string, number, entity, tag and attribute colours on the code surface, all AA on it. Punctuation, operators and plain names stay ink; comments are ink-muted italic.

### Named Rules
**The Three Jobs Rule.** The accent does three jobs: link, focus, current. It never fills a button, a chip, a badge or a background panel; tints of it appear only as text selection, search-match marks and highlighted code lines.

**The Ink Button Rule.** Primary actions and pressed or current chips are filled with ink and lettered in ground. Their hover steps to ink-2. A quiet action is ground with a rule-strong border.

**The Dot-Only Category Rule.** Category colour appears only as a 6px dot beside the category or series name, or as the 9px ring node on the date rail, and only on ground or surface where it clears 3:1. Category colour never tints text, borders, backgrounds or lines.

**The Own Night Rule.** Dark mode is its own palette (#08090a ground, cooler and brighter accent, ground-black text on accent), applied by the toggle or by the OS preference when no theme is saved. Never derive it by inverting light.

## Typography

**Display Font:** DooDoo Text (self-hosted Pretendard subset, variable 45–930, with -apple-system, Apple SD Gothic Neo, Malgun Gothic, system-ui)
**Body Font:** DooDoo Text
**Label/Mono Font:** JetBrains Mono 400 (with ui-monospace, SFMono-Regular, Menlo, Consolas)

**Character:** One Korean-first grotesque carries everything readable, heavy and tightly tracked at the top, open and unhurried in the column. The mono is a data face, not a mood: it marks what is a date, a count, a version or code.

### Hierarchy
- **Display** (760, clamp(2rem → 3rem), 1.2, -0.035em): the post title and page h1s (pages step to clamp(2rem → 2.75rem)). Balanced wrap, keep-all.
- **Headline** (720, clamp(1.4375rem → 1.75rem), 1.3, -0.028em): post h2, 72px above and 18px below. h3 is 1.25rem/680/-0.018em, h4 1.0625rem/650.
- **Title** (700, 20px, 1.4, -0.025em): feed entry titles (18px on phones), series and category heads. Row titles are 16px/600.
- **Lead** (400, 19px, 1.6): the post lead under the title, max 60ch (17px on phones). Page leads are 17px.
- **Body** (400, 17px, 1.8): the post reading column, 68ch, keep-all for Korean and strict kinsoku for Japanese; 16px on phones. UI body elsewhere is 16px/1.6.
- **UI** (400–650, 13–15px): nav, chips, section heads (15px/650), side-column titles (13px/650), meta.
- **Label** (mono 400, 12–13px, tabular figures, no tracking): dates, read time, version-tag numbers, counts, code language label.

### Named Rules
**The Mono Is Data Rule.** JetBrains Mono appears only on dates, times, counts, version-tag numbers, ordered-list markers, footnote marks, tech-stack lines and code. Headings, labels and buttons stay in DooDoo Text.

**The Twelve Pixel Floor Rule.** No text renders below 12px; inline code inside table text is clamped with max(12px, 0.84em).

**The Tight Heading Rule.** Headings are 650–760 weight with negative tracking (-0.01em to -0.035em). Labels are never uppercase and never letter-spaced.

## Layout

Pages sit in a 1120px frame (24px gutter, 16px under 576px, 112px bottom padding). The nav is 56px, sticky, full-width to 1320px. Posts use a grid of one 68ch column, centred from 768px; from 1200px a 248px sticky side column (same-series list above the TOC) joins at an 80px gap. Under 1200px the side column dissolves: the same-series list becomes a horizontal chip strip under the header and the TOC moves into a 목차 button in the nav, so nothing floats over the reading column.

The home page is a changelog feed on a vertical date rail with a 272px sticky side column (series index, category chips) from 1024px; on phones the side column follows the feed. The rail sits at 132px with dates right-aligned to its left; under 640px it moves to the left edge and the date sits above each entry. Archive uses the same rail in a compact one-line form grouped by month. Section heads are a small heading with an aside link over a hairline. Vertical rhythm is in steps of 8: 40px between groups, 48–64px between major sections, 72px above post h2. Every scroll box (code, table, chip strip) scrolls itself; the page never scrolls sideways at 320px.

## Elevation & Depth

Flat and hairline-built. Structure comes from 1px rules and three tonal steps (ground, surface, surface-2). A raised box (code frame, callout, dialog, lock form) gets a gradient border that is plain rule in light and, in dark only, lifts its top edge to a faint white highlight that fades into the rule over 24px (40px on dialogs). Shadows exist only for things that float above the page: the search and shortcut dialogs and the mobile menu and TOC panels.

### Shadow Vocabulary
- **Panel** (`box-shadow: 0 4px 12px rgba(11, 12, 14, 0.08)`; dark `0 4px 12px rgba(0, 0, 0, 0.5)`): mobile menu and mobile TOC panels under the nav.
- **Dialog** (`box-shadow: 0 12px 32px rgba(11, 12, 14, 0.14)`; dark `0 16px 40px rgba(0, 0, 0, 0.6)`): search and shortcut dialogs over a dimmed backdrop.

### Named Rules
**The One Highlight Rule.** The only light effect in the system is the dark-mode 1px top highlight on raised boxes (white at .16 fading to the rule over 24px). No glow, no blur, no glass, no coloured shadow.

**The Float-Only Shadow Rule.** A shadow means the thing floats over content. Inline boxes in the page (code, tables, callouts, chips) are never shadowed.

## Shapes

Small, quiet radii: 4px for inline code and keyboard keys, 6px for every control (chips, tags, buttons, nav links, inputs, pager pages), 10px for raised boxes and frames (code, tables, callouts, dialogs, lock form). Circles are reserved for category dots, rail nodes, the active TOC dot and the avatar. Borders are 1px; the only heavier strokes are the 2px focus ring, the 2px rail-node ring, the 2px bottom edge on keyboard keys and the 2px neutral indent on plain quotes.

## Components

### Buttons
- **Shape:** 6px corners (rounded.md), 40px tall, 16px side padding, 650 weight.
- **Primary:** ink fill, ground letters (404 actions, lock-screen submit at 44px).
- **Hover / Focus:** fill steps to ink-2; focus is the global 2px accent outline at 2px offset.
- **Quiet:** ground fill, rule-strong border, ink letters; hover to surface.
- **Icon button (nav tools):** 34px tall, ground fill, rule border, ink-2 icon; hover takes rule-strong border and ink. The search button carries a `/` key cap; on phones tools go icon-only with accessible names.

### Chips
- **Tag (mono):** 26px, 1px rule border, ground fill, ink-2 mono 12px, optional 6px dot. Used for category and `#tag` labels.
- **Version tag (signature):** the same chip on surface with ink text: dot · series name · muted `#k/N` in mono. It links to the series and reads in full for screen readers ("9편 중 4번째").
- **Chip (filter, category index, language switch):** 32px, 14px sans, dot · name · mono count. Pressed or current fills with ink and letters in ground; the dot gets a 1.5px ground ring.

### Cards / Containers
- **Corner Style:** 10px.
- **Background:** surface, via the raised gradient border.
- **Shadow Strategy:** none in the page (see Elevation & Depth).
- **Border:** 1px rule, top edge lifted in dark.
- **Internal Padding:** 14–20px.
- There are no post cards; lists of posts are rows and rail entries.

### Inputs / Fields
- **Style:** search field 46px, ground fill, 1px rule-strong border, 6px corners, 17px text, muted search icon.
- **Focus:** the field takes the 2px accent outline at 1px offset (focus-within); keyboard-selected results get surface-2 and an inset 2px accent outline.
- **Error:** the lock-screen field switches its border to notice-warn and shows a notice-warn message.

### Navigation
- Sticky 56px bar on ground with a bottom hairline: wordmark (15px/760) left, links right (14px ink-2, 6px corners), then tools (search, theme, 목차 on posts, menu under 900px). The current page is ink at 650 on a surface-2 fill. Under 900px the links fold into a full-width panel with hairline separators and the panel shadow. Without JS the tools hide and the links wrap in place.

### Date Rail Feed (signature)
- A 1px rule-strong line runs through every entry and stops at the first and last visible nodes. Each entry has a 9px ground-filled node with a 2px ring in its category colour on the date line. Left of the rail: the mono date (ink-2, 13px) over the read time (ink-muted, 12px), right-aligned. Right: tag chips, the 20px title, a 15px ink-2 summary up to 62ch. The compact archive variant drops the summary and tightens to one-line entries.
- Order: newest date first; posts of one series published on the same day stay together, latest entry number on top (#6 … #1). Every dated list (home, archive, 404) uses this order.

### Same-Series List
- Desktop: a sticky side list headed by the series dot, name and count; rows pair a mono number with a two-line-clamped title. The current entry is surface-2 and 600 weight with its number in accent. The list keeps its own height (up to 46vh) and the TOC below it shrinks (to a 120px minimum) and scrolls instead. When the list overflows it scrolls in place, only the edge that still hides entries fades (48px mask), and on load the current entry is scrolled into view only if it is clipped or under the fade.
- Under 1200px: a horizontal strip of 44×36px number chips under the header; the current chip takes an accent border; edges fade only while the strip overflows.

### Series List
- Dot · name · mono count, with an optional second line of the latest date and title. Used in the home side column and on About; the series page expands each line into a sticky head beside its numbered entries, with a mono count and period (`2026.03–2026.11`, a single month when the series starts and ends in the same month).

### Code Frame
- A raised 10px frame with a 38px header strip (mono language label left, a 26px copy button right) over a hairline, then 14px/1.7 mono code. Code sets no ligatures (`->` stays two characters). Line numbers appear only from five lines, and never on `text` blocks or compiler output (a first line starting `error[`/`warning:` already carries rustc's own gutter); highlighted lines take a 12% accent wash. A bare `<pre>` gets the same frame without the header.

### Table
- One 1px rule frame at 10px; a surface header row in 13px/650 ink-2; 15px cells with hairline row separators, tabular figures, the first column at 600 and numeric columns right-aligned. Wide tables scroll inside the frame; under 768px inline code in a cell may break mid-identifier so a two-column table fits the phone.

### Callout
- A plain quote is a 20px indent behind a 2px rule-strong line in ink-2. A notice (참고·팁·중요·주의·경고) is a raised surface box with a 13px/700 label; 경고 and 주의 tint the border and label with notice-warn.

### Search Dialog
- A native modal `<dialog>` 720px wide at 10vh, a raised surface with the dialog shadow, opening with a 180ms fade-and-drop (skipped under reduced motion); full-screen on phones. Results are hairline-separated rows (16px/700 title, 14px ink-2 excerpt) with accent-tinted matches.

### Lock Screen
- The StatiCrypt password page uses the same tokens: hairline wordmark bar, a 480px column with page-h1 and lead, a raised 10px form with the bordered field and a 44px ink submit button, and a plain accent back link.

## Do's and Don'ts

### Do:
- **Do** keep the accent to links, focus rings and current markers, and draw focus as a 2px accent outline.
- **Do** fill primary buttons and pressed chips with ink and letter them in ground, stepping to ink-2 on hover.
- **Do** show category only as a 6px dot (or the 9px rail node) next to the category or series name, on ground or surface.
- **Do** set dates, counts, version-tag numbers and code in JetBrains Mono with tabular figures, and everything else in DooDoo Text.
- **Do** build structure from 1px rule hairlines and the ground → surface → surface-2 steps.
- **Do** give raised boxes the gradient border so dark mode lifts the top edge (white .16 fading to rule over 24px).
- **Do** keep the post column at 68ch and 17px/1.8, and let code, tables and chip strips scroll inside their own box.
- **Do** design dark and light as separate palettes and check every text pair for AA in both.

### Don't:
- **Don't** fill buttons, chips, badges or panels with the accent, or use it as decoration.
- **Don't** tint text, borders, backgrounds or lines with category colour.
- **Don't** set text below 12px, uppercase a label or letter-space it.
- **Don't** use glow, blur, glassmorphism, neon or coloured shadows; shadows belong only to floating panels and dialogs.
- **Don't** render post lists as cards; use dated rows and rail entries.
- **Don't** dress code as a terminal (traffic-light dots, `$` prompts, blinking cursors).
- **Don't** bring back railway-line rails, running-head bands or ruled print cards from the retired timetable world.
- **Don't** use purple-to-blue gradients anywhere.
