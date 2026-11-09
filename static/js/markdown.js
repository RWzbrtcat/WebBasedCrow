// ============================================
// 共享 Markdown 渲染工具
// 依赖：marked.min.js、purify.min.js、highlight.min.js（需先加载）
// ============================================

// 开启 GitHub 风格 Markdown，并让单个换行也生效
marked.setOptions({
    gfm: true,
    breaks: true
});

// 修补 marked v12 的强调定界符正则：当包裹内容以括号等标点结尾、后面紧跟文字时
// （如 **加粗）**后面），闭合的 ** 会被误判为「仅左边界」而无法闭合，导致加粗失效。
// 这里把「标点 + 定界符 + 文字」从「左边界」改为「可左可右」，使其能正常闭合。
(function patchEmphasisDelimiters() {
    const inline = marked.Lexer.rules.inline;
    const emStrongRDelimAst = /^[^_*]*?__[^_*]*?\*[^_*]*?(?=__)|[^*]+(?=[^*])|(?!\*)[\p{P}\p{S}](\*+)(?=[\s]|$)|[^\p{P}\p{S}\s](\*+)(?!\*)(?=[\p{P}\p{S}\s]|$)|(?!\*)[\s](\*+)(?=[^\p{P}\p{S}\s])|[\s](\*+)(?!\*)(?=[\p{P}\p{S}])|(?!\*)[\p{P}\p{S}](\*+)(?!\*)(?=[\p{P}\p{S}]|[^\p{P}\p{S}\s])|[^\p{P}\p{S}\s](\*+)(?=[^\p{P}\p{S}\s])/gu;
    const emStrongRDelimUnd = /^[^_*]*?\*\*[^_*]*?_[^_*]*?(?=\*\*)|[^_]+(?=[^_])|(?!_)[\p{P}\p{S}](_+)(?=[\s]|$)|[^\p{P}\p{S}\s](_+)(?!_)(?=[\p{P}\p{S}\s]|$)|(?!_)[\s](_+)(?=[^\p{P}\p{S}\s])|[\s](_+)(?!_)(?=[\p{P}\p{S}])|(?!_)[\p{P}\p{S}](_+)(?!_)(?=[\p{P}\p{S}]|[^\p{P}\p{S}\s])/gu;
    ['normal', 'gfm', 'breaks', 'pedantic'].forEach((variant) => {
        inline[variant].emStrongRDelimAst = emStrongRDelimAst;
        inline[variant].emStrongRDelimUnd = emStrongRDelimUnd;
    });
})();

// 将 Markdown 文本渲染为安全的 HTML 字符串
function renderMarkdown(text) {
    if (!text || !text.trim()) return '';
    const html = marked.parse(text);
    return DOMPurify.sanitize(html);
}

// ===== 代码块高亮的记忆化 =====
// 编辑器每敲一个键都会重建预览，如果每次都把全文所有代码块重新 highlight，
// 一篇 3 万字、40 个代码块的长文光这一项就是 10ms+/键（左右两栏各算一遍 ⇒ 双倍）。
// 但打字时真正变动的通常只有一个块、甚至零个块（改正文时）。
// 这里按「语言 + 源码」缓存高亮结果：改正文时 100% 命中，改代码时也只重算那一块。
// 编辑器左栏（editor.js 的 highlightCode）用的是另一份缓存，两边键格式一致、互不影响。
const hlCache = new Map();
const HL_CACHE_LIMIT = 300;

function highlightToHtml(code, lang) {
    const key = lang + '\u0000' + code;
    const hit = hlCache.get(key);
    if (hit !== undefined) return hit;

    let html = null;
    try {
        html = hljs.highlight(code, { language: lang }).value;
    } catch (e) {
        html = null;
    }
    if (html == null) return null;

    // 简单容量控制：超过上限整体清空。缓存只是加速手段，清空不会影响正确性。
    if (hlCache.size > HL_CACHE_LIMIT) hlCache.clear();
    hlCache.set(key, html);
    return html;
}

// 从 <code class="language-cpp"> 里取出语言名
function codeLangOf(block) {
    const m = /(?:^|\s)(?:language|lang)-([\w+#.-]+)/.exec(block.className || '');
    return m ? m[1].toLowerCase() : '';
}

// 渲染 Markdown 到指定元素，并对代码块做语法高亮
function renderMarkdownInto(el, text) {
    // 只词法一次：marked.parse 内部就是 lexer + parser，而 attachSourceOffsets
    // 还要再词法一遍拿 token —— 长文里这等于把整篇文档解析两遍。
    // 这里手动拆开，token 复用给偏移标注。
    let tokens = null;
    let html = '';
    try {
        tokens = marked.lexer(text);
        html = marked.parser(tokens);
    } catch (e) {
        tokens = null;
        html = renderMarkdown(text);
    }
    el.innerHTML = DOMPurify.sanitize(html);

    if (window.hljs) {
        el.querySelectorAll('pre code').forEach((block) => {
            // Mermaid 交给图表渲染，不做代码高亮
            if (block.classList.contains('language-mermaid') || block.classList.contains('lang-mermaid')) return;
            // 有明确语言标记走缓存；没有标记的交给 highlightElement 自动识别
            // （这类块很少见，且自动识别结果不适合按源码缓存复用）
            const lang = codeLangOf(block);
            if (lang && hljs.getLanguage(lang)) {
                const cached = highlightToHtml(block.textContent, lang);
                if (cached != null) {
                    block.innerHTML = cached;
                    block.classList.add('hljs');
                    block.dataset.highlighted = 'yes';
                    return;
                }
            }
            hljs.highlightElement(block);
        });
    }
    attachHeadingIds(el);
    attachSourceOffsets(el, text, tokens);
    renderMermaidIn(el);
}

// ===== Mermaid 图表支持 =====
// 只有文中出现 ```mermaid 时才按需加载图表库，避免拖慢首屏；多 CDN 依次回退
const MERMAID_CDNS = [
    'https://fastly.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js',  // 国内访问较快
    'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js',
    'https://unpkg.com/mermaid@11/dist/mermaid.min.js'
];
let mermaidLoading = null;

function ensureMermaid() {
    if (window.mermaid) return Promise.resolve(window.mermaid);
    if (mermaidLoading) return mermaidLoading;

    mermaidLoading = new Promise((resolve, reject) => {
        let index = 0;
        const tryNext = () => {
            if (index >= MERMAID_CDNS.length) {
                mermaidLoading = null;
                reject(new Error('Mermaid 资源加载失败'));
                return;
            }
            const script = document.createElement('script');
            script.src = MERMAID_CDNS[index++];
            script.onload = () => {
                if (!window.mermaid) { tryNext(); return; }
                try {
                    window.mermaid.initialize({
                        startOnLoad: false,
                        securityLevel: 'strict',   // 禁止图表里的 HTML 标签与点击跳转
                        theme: 'default',
                        flowchart: { curve: 'basis', useMaxWidth: true },
                        fontFamily: getComputedStyle(document.body).fontFamily || 'sans-serif'
                    });
                } catch (e) { /* 初始化失败不影响后续渲染尝试 */ }
                resolve(window.mermaid);
            };
            script.onerror = tryNext;
            document.head.appendChild(script);
        };
        tryNext();
    });
    return mermaidLoading;
}

// 编辑器里边打字边渲染代价较高：用计时器合并连续调用，只在输入停顿时渲染一次
let mermaidTimer = null;
let mermaidToken = 0;

function renderMermaidIn(el) {
    if (!el) return;
    if (mermaidTimer) clearTimeout(mermaidTimer);
    const hasMermaid = el.querySelector('pre > code.language-mermaid, pre > code.lang-mermaid');
    if (!hasMermaid) return;
    mermaidTimer = setTimeout(() => renderMermaidBlocks(el, ++mermaidToken), 300);
}

async function renderMermaidBlocks(el, token) {
    let mermaid;
    try {
        mermaid = await ensureMermaid();
    } catch (e) {
        console.warn('[mermaid] 加载失败，按普通代码块显示', e);
        return;
    }
    if (token !== mermaidToken) return;   // 已有更新的一轮渲染，放弃本次

    const blocks = Array.from(el.querySelectorAll('pre > code.language-mermaid, pre > code.lang-mermaid'));
    for (let i = 0; i < blocks.length; i++) {
        const code = blocks[i];
        const pre = code.closest('pre');
        if (!pre) continue;
        const source = code.textContent;
        const offset = pre.dataset.offset;   // 保留源文本偏移，双击预览仍能定位

        const box = document.createElement('div');
        box.className = 'mermaid-block';
        if (offset) box.dataset.offset = offset;

        try {
            const { svg } = await mermaid.render(`mermaid-${Date.now()}-${i}`, source);
            if (token !== mermaidToken) return;
            // mermaid 在 securityLevel:strict 下已自行消毒，直接插入以免 DOMPurify 破坏 SVG 结构
            box.innerHTML = svg;
        } catch (err) {
            box.classList.add('mermaid-block-error');
            const tip = document.createElement('div');
            tip.className = 'mermaid-error-tip';
            tip.textContent = 'Mermaid 语法有误，已显示源码';
            const src = document.createElement('pre');
            src.className = 'mermaid-source';
            src.textContent = source;
            box.appendChild(tip);
            box.appendChild(src);
        }
        pre.replaceWith(box);
    }
}

// 为预览中的顶层块级元素标注其在 Markdown 源文本中的字符偏移，
// 用于「双击预览 → 定位到左侧编辑位置」。
// tokens 可由调用方传入（已经词法过一遍时复用，避免长文整篇解析两次）。
function attachSourceOffsets(el, text, tokens) {
    if (!tokens) {
        try {
            tokens = marked.lexer(text);
        } catch (e) {
            return;
        }
    }

    let offset = 0;
    let blockIndex = 0;
    const children = el.children;

    for (const token of tokens) {
        const raw = token.raw || '';
        if (!raw) continue;
        const idx = text.indexOf(raw, offset);
        if (idx === -1) continue;

        if (token.type !== 'space') {
            const block = children[blockIndex];
            if (block) {
                block.dataset.offset = String(idx);
                if (token.type === 'list') {
                    attachListOffsets(block, token, idx);
                }
                blockIndex++;
            }
        }
        offset = idx + raw.length;
    }
}

// 为列表的每个 <li> 标注其在源文本中的偏移，使双击可定位到具体条目
function attachListOffsets(listEl, listToken, baseOffset) {
    const items = listToken.items || [];
    const liEls = Array.from(listEl.children).filter((c) => c.tagName === 'LI');

    let itemOffset = baseOffset;
    items.forEach((item, i) => {
        const raw = item.raw || '';
        const li = liEls[i];
        if (li) {
            li.dataset.offset = String(itemOffset);

            const nested = (item.tokens || []).find((t) => t.type === 'list');
            if (nested) {
                const nestedEl = li.querySelector('ul, ol');
                const first = (nested.items && nested.items[0] && nested.items[0].raw) || '';
                const pos = first ? raw.indexOf(first) : -1;
                if (nestedEl && pos !== -1) {
                    attachListOffsets(nestedEl, nested, itemOffset + pos);
                }
            }
        }
        itemOffset += raw.length;
    });
}

// GitHub 风格标题锚点：转小写、把空格与标点折叠成连字符、保留中文等非 ASCII 字符，
// 与文章内部链接 `[文字](#锚点)` 的书写规则保持一致。
function slugify(text) {
    return String(text == null ? '' : text)
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim()
        .replace(/[\s~`!@#$%^&*()\-_+=[\]{}|\\;:"'“”‘’<>,.?/]+/g, '-')
        .replace(/-{2,}/g, '-')
        .replace(/^-|-$/g, '');
}

// 为渲染出的标题添加 id，使文章内部链接 [文字](#锚点) 可跳转；同名标题按 -1、-2 去重
function attachHeadingIds(el) {
    const used = new Map();
    el.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((h) => {
        const base = slugify(h.textContent);
        if (!base) return;
        let id = base;
        const n = used.get(base) || 0;
        if (n > 0) id = `${base}-${n}`;
        used.set(base, n + 1);
        h.id = id;
    });
}

// 拦截文章内部锚点链接（href 以 # 开头），改为平滑滚动到对应标题，
// 避免浏览器原生 hash 跳转的瞬时定位；rootEl 内部每次渲染只绑定一次即可。
function bindInternalLinks(rootEl) {
    if (!rootEl) return;
    rootEl.addEventListener('click', (e) => {
        const a = e.target.closest('a[href^="#"]');
        if (!a) return;
        const href = a.getAttribute('href');
        if (!href || href === '#') return;
        const target = document.getElementById(href.slice(1));
        if (!target) return;
        e.preventDefault();
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
}
