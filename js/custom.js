/* ========================================
   DooDoo IT Blog - Custom JavaScript
   ========================================
   Note: No removeEventListener needed — MPA (full page reload on navigation).
   Event delegation is used where practical for code quality, not leak prevention.

   localStorage: 'doodoo-blog-theme' (theme choice) only.
   ======================================== */

(function() {
    'use strict';

    /* --- Constants --- */
    var SCROLL_THRESHOLD = 300;           // back-to-top 버튼 표시 스크롤 위치(px)
    var COPY_FEEDBACK_MS = 1500;          // 복사 성공/실패 메시지 표시 시간(ms)

    /* --- Central Scroll Dispatcher ---
       Single rAF throttle for all scroll handlers.
       Each handler receives (scrollTop, scrollPct, docHeight). */
    var scrollHandlers = [];

    function registerScrollHandler(fn) {
        scrollHandlers.push(fn);
    }

    (function() {
        var ticking = false;
        window.addEventListener('scroll', function() {
            if (!ticking) {
                requestAnimationFrame(function() {
                    var scrollTop = window.scrollY || document.documentElement.scrollTop;
                    var docHeight = document.documentElement.scrollHeight - document.documentElement.clientHeight;
                    var scrollPct = docHeight > 0 ? (scrollTop / docHeight) * 100 : 0;
                    for (var i = 0; i < scrollHandlers.length; i++) {
                        scrollHandlers[i](scrollTop, scrollPct, docHeight);
                    }
                    ticking = false;
                });
                ticking = true;
            }
        }, { passive: true });
    })();

    /* --- Dark Mode --- */
    var THEME_KEY = 'doodoo-blog-theme';

    function getStoredTheme() {
        try { return localStorage.getItem(THEME_KEY); } catch(e) { return null; }
    }

    function storeTheme(theme) {
        try { localStorage.setItem(THEME_KEY, theme); } catch(e) { /* silent */ }
    }

    function getPreferredTheme() {
        var stored = getStoredTheme();
        if (stored) return stored;
        return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }

    function setTheme(theme) {
        document.documentElement.setAttribute('data-theme', theme);
        storeTheme(theme);
        updateToggleIcon(theme);
    }

    function updateToggleIcon(theme) {
        var btn = document.querySelector('.dark-mode-toggle');
        if (!btn) return;
        btn.setAttribute('aria-label', theme === 'dark' ? '라이트 모드로 전환' : '다크 모드로 전환');
        var use = btn.querySelector('svg.icon use');
        if (use) use.setAttribute('href', theme === 'dark' ? '#icon-sun' : '#icon-moon');
    }

    function initDarkMode() {
        // Theme is already applied by inline script in head.html (FOUC prevention)
        // updateToggleIcon deferred to DOMContentLoaded to ensure toggle button exists

        document.addEventListener('click', function(e) {
            var toggle = e.target.closest('.dark-mode-toggle');
            if (toggle) {
                e.preventDefault();
                var current = document.documentElement.getAttribute('data-theme');
                setTheme(current === 'dark' ? 'light' : 'dark');
            }
        });

        // Follow OS theme changes when user hasn't set a manual preference
        window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function(e) {
            if (!getStoredTheme()) {
                var newTheme = e.matches ? 'dark' : 'light';
                document.documentElement.setAttribute('data-theme', newTheme);
                updateToggleIcon(newTheme);
            }
        });
    }

    /* --- Back to Top --- */
    function initBackToTop() {
        var btn = document.getElementById('back-to-top');
        if (!btn) return;

        registerScrollHandler(function(scrollTop) {
            if (scrollTop > SCROLL_THRESHOLD) {
                btn.classList.add('visible');
            } else {
                btn.classList.remove('visible');
            }
        });

        btn.addEventListener('click', function() {
            var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
        });
    }

    /* --- Code Block Language Labels ---
       Rouge puts the language on the wrapper (div.highlighter-rouge.language-x),
       not on <code>. The label goes in the frame's header strip, outside the
       horizontally scrolling <pre>, so it never scrolls away. */
    function initCodeLabels() {
        document.querySelectorAll('.post-container div.highlighter-rouge').forEach(function(block) {
            if (block.querySelector('.code-lang-label')) return;
            var match = (block.className || '').match(/language-(\w+)/);
            if (!match || match[1] === 'plaintext' || match[1] === 'text') return;
            var label = document.createElement('span');
            label.className = 'code-lang-label';
            label.textContent = match[1].toUpperCase();
            block.insertBefore(label, block.firstChild);
        });
    }

    /* --- Code Block Line Numbers --- */
    function initLineNumbers() {
        var codeBlocks = document.querySelectorAll('.post-container pre > code');
        codeBlocks.forEach(function(code) {
            if (code.querySelector('.code-line')) return;
            var text = code.textContent;
            if (!text) return;

            // Preserve syntax highlighting: split innerHTML on newlines and wrap
            // each line in a span. Rouge spans may cross a newline (TOML strings,
            // block comments), so every line closes the spans still open at its
            // end and the next line reopens them — each .code-line stays balanced.
            var lineHtmls = balanceLines(code.innerHTML.split('\n'));
            // drop blank lines at the start and end so numbering starts on real code
            // assumes serialized innerHTML: a literal '<' in code text is always &lt;
            function blank(h) { return !h.replace(/<[^>]*>/g, '').trim(); }
            while (lineHtmls.length && blank(lineHtmls[0])) lineHtmls.shift();
            while (lineHtmls.length && blank(lineHtmls[lineHtmls.length - 1])) lineHtmls.pop();
            if (!lineHtmls.length) return;

            code.innerHTML = lineHtmls.map(function(lineHtml) {
                return '<span class="code-line">' + lineHtml + '\n</span>';
            }).join('');
            // 줄 번호는 5줄 이상일 때만 — 짧은 조각에선 소음.
            // Plain text and compiler output (rustc prints its own `12 |` gutter) get none.
            var firstLine = code.textContent.replace(/^\s+/, '');
            var isText = !!code.closest('.language-text, .language-plaintext');
            var isDiagnostic = /^(error|warning)(\[|:)/.test(firstLine);
            if (lineHtmls.length >= 5 && !isText && !isDiagnostic) code.classList.add('has-line-numbers');
        });
    }

    // lines: raw innerHTML pieces split on '\n'. Returns the same lines with the
    // span stack carried across each line break (closed at the end, reopened next).
    function balanceLines(lines) {
        var stack = [];
        return lines.map(function(line) {
            var out = stack.join('');
            line.replace(/<\/?[a-zA-Z][^>]*>|[^<]+|</g, function(tok) {
                if (tok.charAt(0) === '<' && tok.charAt(1) === '/') stack.pop();
                // void elements (serialized without "/>") never close, so never track them
                else if (tok.charAt(0) === '<' && tok.length > 1 && tok.charAt(tok.length - 2) !== '/' &&
                         !/^<(br|img|hr|wbr)\b/i.test(tok)) stack.push(tok);
                out += tok;
                return tok;
            });
            for (var i = stack.length - 1; i >= 0; i--) out += '</' + stack[i].match(/^<([a-zA-Z0-9]+)/)[1] + '>';
            return out;
        });
    }

    /* --- Code Block Line Highlighting --- */
    function initLineHighlight() {
        var pres = document.querySelectorAll('.post-container pre[data-highlight]');
        pres.forEach(function(pre) {
            var highlightAttr = pre.getAttribute('data-highlight');
            if (!highlightAttr) return;

            // 파싱: "3,5-7,10" → Set(3,5,6,7,10)
            var lines = new Set();
            highlightAttr.split(',').forEach(function(part) {
                part = part.trim();
                if (part.indexOf('-') > -1) {
                    var range = part.split('-');
                    var start = parseInt(range[0], 10);
                    var end = parseInt(range[1], 10);
                    for (var i = start; i <= end; i++) lines.add(i);
                } else {
                    lines.add(parseInt(part, 10));
                }
            });

            // .code-line span들에 하이라이트 적용
            var codeLines = pre.querySelectorAll('.code-line');
            codeLines.forEach(function(line, idx) {
                if (lines.has(idx + 1)) {
                    line.classList.add('highlighted');
                }
            });
        });
    }

    /* --- Screen Reader Announcement --- */
    function announceToSR(msg) {
        var el = document.getElementById("sr-status");
        if (el) { el.textContent = msg; setTimeout(function(){ el.textContent = ""; }, 2000); }
    }

    /* --- Enhanced Copy Button (replaces footer.html version) --- */
    function fallbackCopy(text, onSuccess, onFail) {
        var ta = document.createElement("textarea");
        ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta); ta.focus(); ta.select();
        try {
            if (document.execCommand("copy")) { onSuccess(); } else if (onFail) { onFail(); }
        } catch(e) {
            console.warn('Copy failed:', e.message);
            if (onFail) onFail();
        }
        document.body.removeChild(ta);
    }

    function copyToClipboard(text, btn) {
        function onSuccess() {
            btn.textContent = '복사됨';
            btn.classList.add('code-copy-btn--success');
            btn.setAttribute('aria-label', '복사됨');
            announceToSR("클립보드에 복사됐습니다");
            setTimeout(function() { btn.textContent = '복사'; btn.classList.remove('code-copy-btn--success'); btn.setAttribute('aria-label', '코드 복사'); }, COPY_FEEDBACK_MS);
        }
        function onFail() {
            btn.textContent = '복사 실패';
            setTimeout(function() { btn.textContent = '복사'; }, COPY_FEEDBACK_MS);
        }
        if (navigator.clipboard && window.isSecureContext) {
            navigator.clipboard.writeText(text).then(onSuccess).catch(function() {
                fallbackCopy(text, onSuccess, onFail);
            });
        } else {
            fallbackCopy(text, onSuccess, onFail);
        }
    }

    function initCopyButtons() {
        var container = document.querySelector('.post-container');
        if (!container) return;

        // Create copy buttons on each .highlighter-rouge block
        var codeBlocks = container.querySelectorAll('div.highlighter-rouge');
        codeBlocks.forEach(function(block) {
            if (block.querySelector('.code-copy-btn')) return;

            var btn = document.createElement('button');
            btn.className = 'code-copy-btn';
            btn.textContent = '복사';
            btn.setAttribute('aria-label', '코드 복사');
            block.appendChild(btn);
        });

        // Single delegated listener for all copy buttons
        container.addEventListener('click', function(e) {
            var btn = e.target.closest('.code-copy-btn');
            if (!btn) return;

            var block = btn.closest('div.highlighter-rouge');
            if (!block) return;

            var codeCell = block.querySelector('code');
            var text;
            if (codeCell) {
                text = codeCell.textContent;
            } else {
                var pre = block.querySelector('pre');
                text = pre ? pre.textContent : '';
            }
            copyToClipboard(text, btn);
        });
    }

    /* --- Reading Progress Bar --- */
    function initReadingProgress() {
        var bar = document.getElementById('reading-progress-bar');
        if (!bar) return;

        registerScrollHandler(function(scrollTop, scrollPct, docHeight) {
            if (docHeight < 50) { bar.style.display = "none"; return; }
            bar.style.width = Math.min(100, scrollPct) + '%';
        });
    }

    /* --- Image Handling (lazy loading + figure captions, single pass) ---
       Consolidates the former post.html inline script and initLazyImages:
       - post-container imgs: lazy/decoding when missing + figure/figcaption wrap (alt as caption)
       - other imgs: lazy/decoding only when no loading attr (existing attrs untouched) */
    function initLazyImages() {
        var postContainer = document.querySelector('.post-container');
        document.querySelectorAll('img').forEach(function(img) {
            var inPost = postContainer && postContainer.contains(img);
            if (inPost) {
                if (!img.hasAttribute('loading')) {
                    img.setAttribute('loading', 'lazy');
                }
                if (!img.hasAttribute('decoding')) {
                    img.setAttribute('decoding', 'async');
                }
                // alt가 있고 figure 안에 없으면 figure+figcaption 래핑 (시각 동작 현행 유지)
                if (img.alt && img.alt.trim() && !img.closest('figure')) {
                    var figure = document.createElement('figure');
                    var caption = document.createElement('figcaption');
                    caption.textContent = img.alt;
                    // alt를 그대로 복제하므로 스크린리더 2중 낭독 방지 (시각 표시는 유지)
                    caption.setAttribute('aria-hidden', 'true');
                    img.parentNode.insertBefore(figure, img);
                    figure.appendChild(img);
                    figure.appendChild(caption);
                }
            } else if (!img.hasAttribute('loading')) {
                img.setAttribute('loading', 'lazy');
                img.setAttribute('decoding', 'async');
            }
        });
    }

    /* --- GitHub-style Callouts --- */
    function initCallouts() {
        var container = document.querySelector('.post-container');
        if (!container) return;

        // 라벨 텍스트만, 글리프 아이콘 없음
        var CALLOUT_TYPES = {
            NOTE:      { label: '참고' },
            TIP:       { label: '팁' },
            IMPORTANT: { label: '중요' },
            WARNING:   { label: '주의' },
            CAUTION:   { label: '경고' }
        };
        var PATTERN = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/;

        var blockquotes = container.querySelectorAll('blockquote');
        blockquotes.forEach(function(bq) {
            var firstP = bq.querySelector('p');
            if (!firstP) return;

            // Check text content of the first paragraph
            var textContent = firstP.textContent;
            var match = textContent.match(PATTERN);
            if (!match) return;

            var type = match[1];
            var config = CALLOUT_TYPES[type];
            if (!config) return;

            var typeLower = type.toLowerCase();

            // Add callout classes
            bq.classList.add('callout', 'callout-' + typeLower);

            // Build title element
            var titleEl = document.createElement('div');
            titleEl.className = 'callout-title';
            titleEl.textContent = config.label;

            // Remove [!TYPE] text from the paragraph
            // Walk through child nodes to find and remove the pattern
            var walker = document.createTreeWalker(firstP, NodeFilter.SHOW_TEXT, null, false);
            var node;
            while (node = walker.nextNode()) {
                var nodeMatch = node.textContent.match(PATTERN);
                if (nodeMatch) {
                    node.textContent = node.textContent.replace(PATTERN, '');
                    break;
                }
            }

            // Insert title before the first paragraph
            bq.insertBefore(titleEl, firstP);

            // If firstP is now empty, remove it
            if (!firstP.textContent.trim() && !firstP.querySelector('img, code, a')) {
                firstP.remove();
            }
        });
    }

    /* --- Post Content Responsive Wrappers (table + iframe) --- */
    function initResponsiveWrappers() {
        // Wrap tables for horizontal scroll
        document.querySelectorAll('.post-container table').forEach(function(table) {
            if (!table.parentElement.classList.contains('table-responsive')) {
                var wrapper = document.createElement('div');
                wrapper.className = 'table-responsive';
                table.parentNode.insertBefore(wrapper, table);
                wrapper.appendChild(table);
            }
        });
        // Wrap iframes (videos) for responsive sizing
        document.querySelectorAll('.post-container iframe').forEach(function(iframe) {
            if (!iframe.parentElement.classList.contains('responsive-video')) {
                var wrapper = document.createElement('div');
                wrapper.className = 'responsive-video';
                iframe.parentNode.insertBefore(wrapper, iframe);
                wrapper.appendChild(iframe);
            }
        });
    }

    /* --- Scroll Regions (overflowing tables + code blocks) --- */
    // initDiffBlocks가 pre를 다시 만들므로 그 뒤에 실행
    function initScrollRegions() {
        if (!document.querySelector('.post-container')) return;
        // 가로로 넘치는 스크롤 컨테이너(표 래퍼, 코드블록 pre)만 키보드 포커스 가능한 region으로 (WCAG 2.1.1).
        // 포커스가 잡혀야 ←/→가 페이지 이동 단축키 대신 스크롤에 쓰인다 (footer.html isPageTarget).
        function tableLabel(wrapper) {
            var cap = wrapper.querySelector('caption');
            if (cap && cap.textContent.trim()) return cap.textContent.trim();
            for (var el = wrapper.previousElementSibling; el; el = el.previousElementSibling) {
                if (/^H[1-6]$/.test(el.tagName)) {
                    var h = el.cloneNode(true), anchor = h.querySelector('.heading-anchor');
                    if (anchor) anchor.remove();
                    var text = h.textContent.trim();
                    return /표$/.test(text) ? text : text + ' 표';
                }
            }
            return '표';
        }
        function codeLabel(pre) {
            var host = pre.querySelector('code[class*="language-"]') || pre.closest('[class*="language-"]');
            var m = host && host.className.match(/language-(\w+)/);
            return m && m[1] !== 'plaintext' && m[1] !== 'text' ? m[1].toUpperCase() + ' 코드' : '코드';
        }
        // 몇 px 차이로 넘치는 표는 셀 좌우 여백(모바일 8px, _post.scss)을 4px까지 줄여 맞춘다.
        // 줄여도 안 맞으면 원래 여백으로 두고 스크롤.
        function snugTable(wrapper) {
            var table = wrapper.querySelector('table'), row = table && table.rows[0];
            if (!row) return;
            table.style.removeProperty('--tt-cell-pad-x');
            if (!window.matchMedia('(max-width: 767px)').matches) return;
            var over = wrapper.scrollWidth - wrapper.clientWidth;
            if (over <= 1) return;
            var trim = Math.ceil(over / (2 * row.cells.length));
            if (trim > 4) return;
            table.style.setProperty('--tt-cell-pad-x', (8 - trim) + 'px');
            if (wrapper.scrollWidth > wrapper.clientWidth + 1) table.style.removeProperty('--tt-cell-pad-x');
        }
        function updateScrollRegions() {
            holdSplitGlue();
            document.querySelectorAll('.post-container .table-responsive, .post-container pre').forEach(function(el) {
                if (el.tagName === 'PRE' && el.closest('.table-responsive')) return; // 바깥 래퍼가 담당
                if (el.tagName !== 'PRE') snugTable(el);
                if (el.scrollWidth > el.clientWidth + 1) {
                    el.setAttribute('tabindex', '0');
                    el.setAttribute('role', 'region');
                    el.setAttribute('aria-label', el.tagName === 'PRE' ? codeLabel(el) : tableLabel(el));
                } else {
                    el.removeAttribute('tabindex');
                    el.removeAttribute('role');
                    el.removeAttribute('aria-label');
                }
            });
        }
        updateScrollRegions();
        // web fonts (JetBrains Mono for code) change widths after first layout: measure again
        if (document.fonts && document.fonts.ready) document.fonts.ready.then(updateScrollRegions);
        var regionTimer;
        function scheduleRegions() {
            clearTimeout(regionTimer);
            regionTimer = setTimeout(updateScrollRegions, 150);
        }
        window.addEventListener('resize', scheduleRegions);
        // fonts.ready may settle before JetBrains Mono swaps in: measure again when it does
        if (document.fonts) document.fonts.addEventListener('loadingdone', scheduleRegions);
    }

    /* --- Table numerals ---
       Cells that are pure figures (12, 1.5 ms, 30%, O(1) excluded) are set
       right-aligned with tabular figures; a column whose body cells are all
       figures gets a right-aligned header too. */
    var NUMERIC_CELL = /^[-+~≈]?\s*\d[\d,.]*\s*(%|ms|μs|us|ns|s|초|분|시간|ms\/op|ops|tps|qps|rps|kb|mb|gb|tb|kib|mib|gib|b|x|배|개|건|회|편|역|바이트|byte|bytes)?$/i;
    function initTableNumerals() {
        document.querySelectorAll('.post-container table').forEach(function(table) {
            var bodyRows = table.querySelectorAll('tbody tr');
            if (!bodyRows.length) return;
            var cols = {};
            bodyRows.forEach(function(row) {
                Array.prototype.forEach.call(row.cells, function(cell, i) {
                    var text = cell.textContent.trim();
                    if (!cols[i]) cols[i] = { num: 0, total: 0 };
                    if (!text || text === '-' || text === '—') return;
                    cols[i].total++;
                    if (NUMERIC_CELL.test(text)) { cell.classList.add('tt-cell-num'); cols[i].num++; }
                });
            });
            var head = table.querySelector('thead tr');
            if (!head) return;
            Array.prototype.forEach.call(head.cells, function(cell, i) {
                if (cols[i] && cols[i].total && cols[i].num === cols[i].total) cell.classList.add('tt-cell-num');
            });
        });
    }

    /* --- Inline code in tables: break only at identifier seams --- */
    // Under 768px table code wraps (_post.scss). Without JS it may break anywhere;
    // here <wbr> marks the seams instead: after `::` and `_`, before `.`, `<` and
    // `(`, and after a `/` between two code spans (`Mutex`/`RwLock`). Cuts that
    // would split punctuation (`::<`, `..`) or leave a sliver (`f|(x)`, `close|()`)
    // are skipped. Once done the table gets .tt-seamed and switches to
    // overflow-wrap: normal: it wraps only at the seams, and a table still too wide
    // scrolls in its box. <wbr> carries no text, so textContent (copy,
    // search) is unchanged; from 768px up the <wbr>s are display:none.
    var CODE_SEAM = /::|_|[.<(]/g;
    function seamCuts(text) {
        var cuts = [], m;
        CODE_SEAM.lastIndex = 0;
        while ((m = CODE_SEAM.exec(text))) {
            var at = m[0] === '::' || m[0] === '_' ? m.index + m[0].length : m.index;
            if (cuts[cuts.length - 1] === at) continue;
            if (/\W/.test(text.charAt(at - 1)) && /\W/.test(text.charAt(at))) continue;
            // at least 2 characters before the cut and 3 after it, within the word
            var prev = cuts.length ? cuts[cuts.length - 1] : 0;
            var head = Math.min(text.slice(0, at).split(/\s/).pop().length, at - prev);
            var tail = text.slice(at).split(/\s/)[0].length;
            if (head < 2 || tail < 3) continue;
            cuts.push(at);
        }
        return cuts;
    }
    function seam() {
        var w = document.createElement('wbr');
        w.className = 'tt-seam';
        return w;
    }
    // The browser itself may break `#|[cfg]`, `migrate!|()` and `javac -|h`: the
    // attribute and macro-call openers and a 1–2 letter flag go in a span that is
    // nowrap under 768px, so `#`, `()` or `h` is never left alone. From 768px up
    // holdSplitGlue makes only the spans it finds split nowrap (.is-held).
    var CODE_GLUE = /(#!?\[|![(\[{]|-\w{1,2}(?!\w))/;
    function holdSplitGlue() {
        // start over at every call so the held set matches a fresh load at this width
        document.querySelectorAll('.post-container table .tt-glue.is-held').forEach(function(g) {
            g.classList.remove('is-held');
        });
        if (window.matchMedia('(max-width: 767px)').matches) return;
        // holding one span reflows its table and may split another: a few passes
        // ponytail: capped at 3 passes, and splits caused by the 3rd pass are not re-measured
        for (var pass = 0; pass < 3; pass++) {
            var split = Array.prototype.filter.call(
                document.querySelectorAll('.post-container table .tt-glue:not(.is-held)'),
                function(g) { return g.getClientRects().length > 1; });
            if (!split.length) return;
            split.forEach(function(g) { g.classList.add('is-held'); });
        }
    }
    function glued(text) {
        var frag = document.createDocumentFragment(), last = '';
        text.split(CODE_GLUE).forEach(function(part, i) {
            if (!part) return;
            var node = document.createTextNode(part);
            // a flag only after a space, `(` or the start (`-h`, `-XX`), not `utf-8`
            // or `x-1` (no regex lookbehind: Safari < 16.4 can't parse one)
            var flagInWord = part.charAt(0) === '-' && /[\w-]/.test(last);
            last = part.charAt(part.length - 1);
            if (i % 2 && !flagInWord) {
                var span = document.createElement('span');
                span.className = 'tt-glue';
                span.appendChild(node);
                node = span;
            }
            frag.appendChild(node);
        });
        return frag;
    }
    function initTableCodeBreaks() {
        document.querySelectorAll('.post-container table').forEach(function(table) {
            table.querySelectorAll('code').forEach(function(code) {
                if (code.closest('pre') || code.querySelector('wbr, .tt-glue')) return;
                var before = code.previousSibling;
                if (before && before.nodeType === 3 && /\/$/.test(before.nodeValue) &&
                    before.previousSibling && before.previousSibling.nodeName === 'CODE') {
                    code.parentNode.insertBefore(seam(), code);
                }
                var walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
                var nodes = [];
                while (walker.nextNode()) nodes.push(walker.currentNode);
                nodes.forEach(function(node) {
                    var text = node.nodeValue, cuts = seamCuts(text);
                    if (!cuts.length && !CODE_GLUE.test(text)) return;
                    var frag = document.createDocumentFragment(), from = 0;
                    cuts.concat(text.length).forEach(function(to) {
                        if (from) frag.appendChild(seam());
                        frag.appendChild(glued(text.slice(from, to)));
                        from = to;
                    });
                    node.parentNode.replaceChild(frag, node);
                });
            });
            table.classList.add('tt-seamed');
        });
    }

    /* --- Same-line chip strip (under 1200px): keep the current entry in view --- */
    function initSameLineStrip() {
        // the list scrolls sideways under 1200px and vertically above it (its title stays outside)
        var strip = document.querySelector('.tt-sameline__list');
        if (!strip) return;
        var current = strip.querySelector('.is-current');
        // edge cue: mark which side still hides entries (CSS fades only that edge)
        function updateEdges() {
            var max = strip.scrollWidth - strip.clientWidth;
            strip.classList.toggle('can-scroll-start', max > 1 && strip.scrollLeft > 1);
            strip.classList.toggle('can-scroll-end', max > 1 && strip.scrollLeft < max - 1);
            var maxV = strip.scrollHeight - strip.clientHeight;
            strip.classList.toggle('can-scroll-up', maxV > 2 && strip.scrollTop > 2);
            strip.classList.toggle('can-scroll-down', maxV > 2 && strip.scrollTop < maxV - 2);
        }
        // Scroll only as far as needed to bring the current entry clear of the edge
        // fade, keeping the earliest entries in view. (Fade sizes match _post.scss.)
        var FADE_X = 28, FADE_Y = 48;
        function revealCurrent() {
            if (!current) return;
            var r = strip.getBoundingClientRect(), c = current.getBoundingClientRect();
            var maxX = strip.scrollWidth - strip.clientWidth;
            if (maxX > 1) {
                // chip strip: positions in scroll coordinates (offsetLeft depends on offsetParent)
                var right = c.right - r.left + strip.scrollLeft;
                var isLast = !current.nextElementSibling;
                // past the right fade, plus half a chip so the next one peeks out as a cue
                var x = right - strip.clientWidth + (isLast ? 0 : FADE_X + c.width / 2);
                strip.scrollLeft = Math.max(0, Math.min(maxX, x));
            }
            strip.style.paddingBottom = '';
            var maxY = strip.scrollHeight - strip.clientHeight;
            if (maxY > 2) {
                // vertical list: start at an entry's top edge (never mid-title) — the first
                // entry whose top, as scrollTop, leaves the current one above the bottom fade
                var base = r.top - strip.scrollTop;
                var bottom = c.bottom - base;
                var items = strip.children, y = 0;
                for (var i = 0; i < items.length; i++) {
                    y = items[i].getBoundingClientRect().top - base;
                    var endPad = y >= maxY - 2 ? 0 : FADE_Y;   // at the end there is no bottom fade
                    if (bottom - y <= strip.clientHeight - endPad) break;
                }
                // near the end that edge can lie past the last scroll position:
                // extend the list's bottom padding just enough to reach it
                if (y > maxY) {
                    var pad = parseFloat(getComputedStyle(strip).paddingBottom) || 0;
                    strip.style.paddingBottom = (pad + y - maxY) + 'px';
                }
                strip.scrollTop = y;
            }
        }
        revealCurrent();
        updateEdges();
        // web fonts change line wraps (and so the list height) after first layout
        if (document.fonts && document.fonts.ready) document.fonts.ready.then(function() { revealCurrent(); updateEdges(); });
        if (document.fonts) document.fonts.addEventListener('loadingdone', function() { revealCurrent(); updateEdges(); });
        strip.addEventListener('scroll', updateEdges, { passive: true });
        window.addEventListener('resize', updateEdges);
    }



    /* ========================================
       Site chrome (moved from nav.html / footer.html inline scripts)
       ======================================== */

    /* --- Mobile menu: closed = display:none (out of Tab order), Esc / outside click closes --- */
    function initNavMenu() {
        var btn = document.querySelector('.tt-nav__menu');
        var menu = document.getElementById('tt-menu');
        if (!btn || !menu) return;
        function setOpen(open, returnFocus) {
            menu.classList.toggle('is-open', open);
            btn.setAttribute('aria-expanded', open ? 'true' : 'false');
            if (!open && returnFocus) btn.focus();
        }
        btn.addEventListener('click', function() {
            // one dropdown at a time: opening the menu folds the 목차 panel
            var toc = document.getElementById('toc-panel');
            if (toc && toc.classList.contains('mobile-toc-panel--open')) {
                toc.classList.remove('mobile-toc-panel--open');
                var tb = document.querySelector('.mobile-toc-toggle');
                if (tb) tb.setAttribute('aria-expanded', 'false');
            }
            setOpen(btn.getAttribute('aria-expanded') !== 'true', false);
            if (menu.classList.contains('is-open')) {
                var first = menu.querySelector('a');
                if (first) first.focus();
            }
        });
        document.addEventListener('keydown', function(e) {
            if (e.key === 'Escape' && menu.classList.contains('is-open')) setOpen(false, true);
        });
        document.addEventListener('click', function(e) {
            if (!menu.classList.contains('is-open')) return;
            if (menu.contains(e.target) || btn.contains(e.target)) return;
            setOpen(false, false);
        });
        // Leaving the phone layout closes it, so the desktop row never inherits an "open" state
        window.matchMedia('(min-width: 900px)').addEventListener('change', function() { setOpen(false, false); });
    }

    /* --- Native <dialog> helpers: showModal = focus trap + inert page; focus returns to the opener --- */
    function openDialog(dialog, opener) {
        if (!dialog || dialog.open) return;
        dialog._opener = opener || document.activeElement;
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
    }

    function initDialogs() {
        document.querySelectorAll('dialog.tt-dialog').forEach(function(dialog) {
            dialog.addEventListener('close', function() {
                var opener = dialog._opener;
                dialog._opener = null;
                if (opener && document.contains(opener) && typeof opener.focus === 'function') opener.focus();
            });
            // Native showModal already makes the page inert; this keeps Tab cycling
            // inside the dialog instead of passing through the browser chrome.
            dialog.addEventListener('keydown', function(e) {
                if (e.key !== 'Tab') return;
                var f = Array.prototype.filter.call(
                    dialog.querySelectorAll('a[href], button, input, [tabindex]:not([tabindex="-1"])'),
                    function(el) { return !el.disabled && el.offsetParent !== null; });
                if (!f.length) return;
                var first = f[0], last = f[f.length - 1];
                if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
                else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
            });
            dialog.addEventListener('click', function(e) {
                if (e.target.closest('[data-dialog-close]')) { dialog.close(); return; }
                // a click on the backdrop lands on the <dialog> element itself
                if (e.target === dialog) {
                    var r = dialog.getBoundingClientRect();
                    var inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
                    if (!inside) dialog.close();
                }
            });
        });
        var shortcuts = document.getElementById('shortcuts-dialog');
        document.querySelectorAll('[data-shortcuts-open]').forEach(function(b) {
            b.addEventListener('click', function() { openDialog(shortcuts, b); });
        });
    }

    /* --- Search (Pagefind, lazy-loaded on first open) --- */
    function initSearch() {
        var dialog = document.getElementById('search-dialog');
        if (!dialog) return;
        var input = document.getElementById('search-input');
        var results = document.getElementById('search-results');
        var count = document.getElementById('search-result-count');
        var empty = document.getElementById('search-empty-state');
        var emptyText = empty.querySelector('.tt-search__empty-text');
        var pagefind = null, timer = null, activeIdx = -1, seq = 0;

        function ensurePagefind() {
            if (pagefind) return Promise.resolve(pagefind);
            return import(dialog.getAttribute('data-pagefind')).then(function(pf) {
                return Promise.resolve(pf.init && pf.init()).then(function() { pagefind = pf; return pf; });
            }).catch(function() { return null; });
        }

        function escapeHtml(str) {
            return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        }

        // Excerpt hygiene: drop runs of drawing glyphs (box drawing, blocks, shapes,
        // dingbats) and start at a sentence boundary when the match is mid-text.
        var GLYPH_RUN = /[\u2500-\u25FF\u2700-\u27BF]{2,}/g;
        function cleanExcerpt(html) {
            var out = (html || '').replace(GLYPH_RUN, ' ').replace(/\s{2,}/g, ' ').trim();
            var firstMark = out.indexOf('<mark>');
            if (firstMark > 0) {
                var head = out.slice(0, firstMark);
                var re = /(?:[.!?。]|다\.|요\.)\s+/g, m, cut = -1;
                while ((m = re.exec(head))) cut = m.index + m[0].length;
                // no sentence start before the match: say honestly that this is mid-text
                out = cut > 0 ? out.slice(cut) : '… ' + out;
            }
            return out;
        }

        function reset() {
            results.innerHTML = '';
            count.textContent = '';
            empty.hidden = true;
            activeIdx = -1;
            input.removeAttribute('aria-activedescendant');
            input.setAttribute('aria-expanded', 'false');
        }

        function setActive(idx) {
            var items = results.querySelectorAll('[role="option"]');
            items.forEach(function(o) { o.setAttribute('aria-selected', 'false'); o.parentNode.classList.remove('is-active'); });
            if (idx < 0 || idx >= items.length) { activeIdx = -1; input.removeAttribute('aria-activedescendant'); return; }
            activeIdx = idx;
            items[idx].setAttribute('aria-selected', 'true');
            items[idx].parentNode.classList.add('is-active');
            input.setAttribute('aria-activedescendant', items[idx].id);
            items[idx].scrollIntoView({ block: 'nearest' });
        }

        function run() {
            var q = input.value.trim();
            var mine = ++seq;
            if (!q) { reset(); return; }
            ensurePagefind().then(function(pf) {
                if (mine !== seq) return;
                if (!pf) {
                    reset();
                    count.textContent = '검색을 쓸 수 없음';
                    empty.hidden = false;
                    emptyText.textContent = '검색 색인을 불러오지 못했습니다. (로컬 빌드에는 Pagefind 색인이 없을 수 있습니다.)';
                    return;
                }
                return pf.search(q).then(function(search) {
                    return Promise.all(search.results.slice(0, 20).map(function(r) { return r.data(); })).then(function(data) {
                        if (mine !== seq) return;
                        reset();
                        if (!data.length) {
                            count.textContent = '검색 결과 없음';   // role=status announces it
                            empty.hidden = false;
                            emptyText.textContent = '"' + q + '"에 맞는 글이 없습니다. ' + (q.length <= 2 ? '조금 더 긴 검색어로 찾아보세요.' : '다른 낱말로 찾아보세요.');
                            return;
                        }
                        count.textContent = search.results.length + '편 찾음' + (search.results.length > 20 ? ' (앞 20편 표시)' : '');
                        results.innerHTML = data.map(function(r, i) {
                            var title = r.meta && r.meta.title ? escapeHtml(r.meta.title) : '제목 없음';
                            // Pagefind excerpts are pre-escaped with <mark> highlights
                            // combobox pattern: the link itself is the option (role=option is allowed on <a href>,
                            // so middle-click / open-in-new-tab still work); arrows move aria-selected, Tab skips them
                            return '<li role="none"><a role="option" id="search-opt-' + i + '" aria-selected="false" tabindex="-1" href="' + escapeHtml(r.url) + '">' +
                                '<span class="tt-search__title">' + title + '</span>' +
                                '<span class="tt-search__excerpt">' + cleanExcerpt(r.excerpt) + '</span></a></li>';
                        }).join('');
                        input.setAttribute('aria-expanded', 'true');
                    });
                });
            });
        }

        input.addEventListener('input', function() { clearTimeout(timer); timer = setTimeout(run, 180); });
        input.addEventListener('keydown', function(e) {
            // type=search would spend the first Esc on clearing the text; Esc always closes here
            if (e.key === 'Escape') { e.preventDefault(); dialog.close(); return; }
            var items = results.querySelectorAll('[role="option"]');
            if (!items.length) return;
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive(activeIdx + 1 >= items.length ? 0 : activeIdx + 1); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(activeIdx - 1 < 0 ? items.length - 1 : activeIdx - 1); }
            else if (e.key === 'Enter' && activeIdx >= 0) {
                e.preventDefault();
                window.location.href = items[activeIdx].href;
            }
        });
        dialog.addEventListener('close', function() { input.value = ''; reset(); });

        document.querySelectorAll('[data-search-open]').forEach(function(b) {
            b.addEventListener('click', function() {
                openDialog(dialog, b);
                input.focus();
                ensurePagefind();
            });
        });

        window.ttOpenSearch = function() {
            openDialog(dialog, document.activeElement);
            input.focus();
            ensurePagefind();
        };
    }

    /* --- Keyboard shortcuts ---
       Single-key shortcuts fire only when focus is on the page itself — never in inputs,
       scrollable regions (tables, code), links, buttons, or while text is selected,
       and never with a modifier held (Cmd+← etc. stay the browser's). */
    function isPageTarget(e) {
        var t = e.target;
        if (e.ctrlKey || e.metaKey || e.altKey) return false;
        if (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName || '')) return false;
        if (t.closest && t.closest('pre, .table-responsive, [role=region], [tabindex], a, button, summary, dialog')) return false;
        var sel = window.getSelection && window.getSelection();
        return !(sel && !sel.isCollapsed);
    }

    function initShortcuts() {
        var pending = null, pendingTimer = null;
        var shortcuts = document.getElementById('shortcuts-dialog');
        document.addEventListener('keydown', function(e) {
            if (document.querySelector('dialog[open], .lightbox-overlay.active')) return;
            if (!isPageTarget(e)) { pending = null; return; }

            if (e.key === '/' && !e.shiftKey) {
                e.preventDefault();
                if (window.ttOpenSearch) window.ttOpenSearch();
                return;
            }
            if (e.key === '?' || (e.key === '/' && e.shiftKey)) {
                e.preventDefault();
                openDialog(shortcuts, document.activeElement);
                return;
            }
            if (e.key === 'g') {
                pending = 'g';
                clearTimeout(pendingTimer);
                pendingTimer = setTimeout(function() { pending = null; }, 1000);
                return;
            }
            if (pending === 'g') {
                pending = null;
                if (e.key === 'h') window.location.href = '/';
                else if (e.key === 'a') window.location.href = '/archive/';
                else if (e.key === 'p') window.location.href = '/private/';
                return;
            }
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                var link = document.querySelector('.tt-sameline a[rel="' + (e.key === 'ArrowLeft' ? 'prev' : 'next') + '"]');
                if (link) window.location.href = link.href;
            }
        });

        // Easter egg: ↑↑↓↓←→←→BA flips the hue for 3 seconds (skipped under reduced motion)
        var code = ['ArrowUp','ArrowUp','ArrowDown','ArrowDown','ArrowLeft','ArrowRight','ArrowLeft','ArrowRight','b','a'], n = 0;
        document.addEventListener('keydown', function(e) {
            n = (e.key === code[n]) ? n + 1 : (e.key === code[0] ? 1 : 0);
            if (n === code.length) {
                n = 0;
                if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
                document.body.style.filter = 'hue-rotate(180deg)';
                setTimeout(function() { document.body.style.filter = ''; }, 3000);
            }
        });
    }

    /* --- Hover prefetch for same-site links --- */
    function initPrefetch() {
        var done = {}, timer = null;
        document.addEventListener('mouseover', function(e) {
            var link = e.target.closest('a[href]');
            if (!link || link.hostname !== location.hostname || link.href === location.href) return;
            if (link.getAttribute('href').charAt(0) === '#' || done[link.href]) return;
            if (link.protocol !== 'https:' && link.protocol !== 'http:') return;
            timer = setTimeout(function() {
                var l = document.createElement('link');
                l.rel = 'prefetch';
                l.href = link.href;
                document.head.appendChild(l);
                done[link.href] = true;
            }, 200);
        }, { passive: true });
        document.addEventListener('mouseout', function() { clearTimeout(timer); }, { passive: true });
    }

    /* --- Language switch (About): ?lang=kr|en|ja, buttons with aria-pressed --- */
    function initLangSwitch() {
        var group = document.querySelector('[data-lang-switch]');
        if (!group) return;
        var langs = ['kr', 'en', 'ja'];
        // <title> keeps the site-name suffix; only the page name in front follows the h1
        var titleSuffix = document.title.indexOf(' | ') > -1 ? document.title.slice(document.title.indexOf(' | ')) : '';
        function render(lang) {
            if (langs.indexOf(lang) === -1) lang = 'kr';
            langs.forEach(function(l) {
                var el = document.querySelector('.' + l);
                if (el) { el.style.display = l === lang ? 'block' : 'none'; el.classList.toggle('active', l === lang); }
            });
            group.querySelectorAll('[data-lang]').forEach(function(b) {
                b.setAttribute('aria-pressed', b.getAttribute('data-lang') === lang ? 'true' : 'false');
            });
            // page head follows the body language (texts live in data-i18n-* on the element)
            var htmlLang = { kr: 'ko', en: 'en', ja: 'ja' }[lang];
            document.querySelectorAll('[data-i18n-' + lang + ']').forEach(function(el) {
                el.textContent = el.getAttribute('data-i18n-' + lang);
                el.setAttribute('lang', htmlLang);
            });
            document.documentElement.lang = htmlLang;
            var h1 = document.querySelector('h1[data-i18n-' + lang + ']');
            if (h1) document.title = h1.getAttribute('data-i18n-' + lang) + titleSuffix;
        }
        group.addEventListener('click', function(e) {
            var b = e.target.closest('[data-lang]');
            if (!b) return;
            var lang = b.getAttribute('data-lang');
            var params = new URLSearchParams(location.search);
            params.set('lang', lang);
            history.replaceState(null, '', location.pathname + '?' + params.toString() + location.hash);
            render(lang);
        });
        render(new URLSearchParams(location.search).get('lang'));
    }

    /* --- Archive: category filter over the full list (one page, no hash) --- */
    function initArchiveFilter() {
        var bar = document.querySelector('[data-archive-filter]');
        if (!bar) return;
        var status = document.querySelector('[data-archive-status]');
        var rows = document.querySelectorAll('.tt-month li[data-cat]');
        var months = document.querySelectorAll('[data-month]');
        bar.hidden = false;
        bar.addEventListener('click', function(e) {
            var b = e.target.closest('[data-cat]');
            if (!b) return;
            var cat = b.getAttribute('data-cat');
            bar.querySelectorAll('[data-cat]').forEach(function(x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
            var shown = 0;
            rows.forEach(function(r) {
                var on = cat === 'all' || r.getAttribute('data-cat') === cat;
                r.hidden = !on;
                if (on) shown++;
            });
            months.forEach(function(m) {
                var n = m.querySelectorAll('li[data-cat]:not([hidden])').length;
                m.hidden = n === 0;
                var c = m.querySelector('[data-month-count]');
                if (c) c.textContent = n;
            });
            if (status) status.textContent = (cat === 'all' ? '전체' : b.textContent.replace(/\d+$/, '').trim()) + ' — ' + shown + '편';
        });
    }

    /* --- PWA removed: release any old service worker still registered (sw.js is a kill-switch too) --- */
    function releaseServiceWorkers() {
        if (!('serviceWorker' in navigator)) return;
        navigator.serviceWorker.getRegistrations().then(function(regs) {
            regs.forEach(function(r) { r.unregister(); });
        }).catch(function() {});
    }

    /* --- Init --- */
    // Dark mode must init immediately (before DOMContentLoaded to prevent flash)
    initDarkMode();

    document.addEventListener('DOMContentLoaded', function() {
        updateToggleIcon(getPreferredTheme());
        initNavMenu();
        initDialogs();
        initSearch();
        initShortcuts();
        initPrefetch();
        initLangSwitch();
        initArchiveFilter();
        releaseServiceWorkers();
        initResponsiveWrappers();
        initBackToTop();
        initReadingProgress();
        initCodeLabels();
        initLineNumbers();
        initLineHighlight();
        initCopyButtons();
        initLazyImages();
        initTableNumerals();
        initTableCodeBreaks();
        initSameLineStrip();
        initScrollRegions();
        initCallouts();


    });
})();
