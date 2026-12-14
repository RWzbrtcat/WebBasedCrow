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

// ===== 数学公式支持（$$...$$）=====
// 在 marked 解析阶段把公式替换成占位节点：LaTeX 里的 _、*、< 不会被当成 Markdown 语法；
// 同时 token.raw 保留原文，编辑器「双击预览定位」的偏移仍然准确。
let activeMathStore = null;

function mathPlaceholderHtml(index, block) {
    const tag = block ? 'div' : 'span';
    const cls = block ? 'math-placeholder math-block' : 'math-placeholder math-inline';
    return `<${tag} class="${cls}" data-math-index="${index}">MATH_PLACEHOLDER_${index}</${tag}>`;
}

marked.use({
    extensions: [
        {
            name: 'mathBlock',
            level: 'block',
            tokenizer(src) {
                // 独占一行的 $$...$$：定界符各占一行，或整段写在同一行；
                // 不允许「行内公式 + 后文」被误吞成跨段落块级公式。
                let match = /^\$\$[ \t]*\r?\n([\s\S]*?)\r?\n\$\$[ \t]*(?=\r?\n|$)/.exec(src);
                if (!match) match = /^\$\$([^\n$]+?)\$\$[ \t]*(?=\r?\n|$)/.exec(src);
                if (!match || !match[1].trim()) return;
                return { type: 'mathBlock', raw: match[0], text: match[1].trim() };
            },
            renderer(token) {
                const idx = activeMathStore ? activeMathStore.push({ text: token.text, block: true }) - 1 : -1;
                return mathPlaceholderHtml(idx, true);
            }
        },
        {
            name: 'mathInline',
            level: 'inline',
            // startInline 钩子：让普通文本在 $$ 前断开，否则行内 tokenizer 永远从段首开始匹配
            start(src) { return src.indexOf('$$'); },
            tokenizer(src) {
                // 夹在正文中间的 $$...$$；代码块 / 行内代码里的 $$ 不会被送到这里
                const match = /^\$\$([^\n$]+?)\$\$/.exec(src);
                if (!match || !match[1].trim()) return;
                return { type: 'mathInline', raw: match[0], text: match[1].trim() };
            },
            renderer(token) {
                const idx = activeMathStore ? activeMathStore.push({ text: token.text, block: false }) - 1 : -1;
                return mathPlaceholderHtml(idx, false);
            }
        }
    ]
});

// 将 Markdown 文本渲染为安全的 HTML 字符串
function renderMarkdown(text, mathStore = []) {
    if (!text || !text.trim()) return '';
    activeMathStore = mathStore;
    let html;
    try {
        html = marked.parse(text);
    } finally {
        activeMathStore = null;
    }
    return DOMPurify.sanitize(html);
}

// 渲染 Markdown 到指定元素，并对代码块做语法高亮
function renderMarkdownInto(el, text) {
    const mathStore = [];
    el.innerHTML = renderMarkdown(text, mathStore);
    if (window.hljs) {
        el.querySelectorAll('pre code').forEach((block) => {
            // Mermaid 交给图表渲染，不做代码高亮
            if (block.classList.contains('language-mermaid') || block.classList.contains('lang-mermaid')) return;
            hljs.highlightElement(block);
        });
    }
    attachHeadingIds(el);
    attachSourceOffsets(el, text);
    renderMermaidIn(el);
    renderMathIn(el, mathStore);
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

// ===== 数学公式支持（KaTeX，按需加载）=====
// 与 Mermaid 一样：只有文中出现 $$...$$ 时才加载，多个 CDN 依次回退；
// 加载失败或公式语法错误时保留源码，避免内容凭空消失。
const KATEX_CDNS = [
    'https://fastly.jsdelivr.net/npm/katex@0.16.11/dist/',
    'https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/',
    'https://unpkg.com/katex@0.16.11/dist/'
];
let katexLoading = null;

function ensureKaTeX() {
    if (window.katex) return Promise.resolve(window.katex);
    if (katexLoading) return katexLoading;

    katexLoading = new Promise((resolve, reject) => {
        let index = 0;
        const tryNext = () => {
            if (index >= KATEX_CDNS.length) {
                katexLoading = null;
                reject(new Error('KaTeX 资源加载失败'));
                return;
            }
            const base = KATEX_CDNS[index++];
            const css = document.createElement('link');
            css.rel = 'stylesheet';
            css.href = base + 'katex.min.css';
            document.head.appendChild(css);

            const script = document.createElement('script');
            script.src = base + 'katex.min.js';
            script.onload = () => {
                if (!window.katex) { css.remove(); tryNext(); return; }
                resolve(window.katex);
            };
            script.onerror = () => { css.remove(); tryNext(); };
            document.head.appendChild(script);
        };
        tryNext();
    });
    return katexLoading;
}

// 编辑器里边打字边渲染代价较高：合并连续调用，只在上次输入停顿时渲染一次
let mathTimer = null;
let mathToken = 0;

function renderMathIn(el, store) {
    if (!el || !store || !store.length) return;
    if (mathTimer) clearTimeout(mathTimer);
    const token = ++mathToken;
    mathTimer = setTimeout(() => renderMathBlocks(el, store, token), 300);
}

function buildMathFallback(seg, block, tipText) {
    const box = document.createElement(block ? 'div' : 'span');
    box.className = block ? 'math-block math-block-error' : 'math-inline math-inline-error';
    box.title = tipText;
    if (block) {
        const tip = document.createElement('div');
        tip.className = 'math-error-tip';
        tip.textContent = tipText;
        const src = document.createElement('pre');
        src.className = 'math-source';
        src.textContent = seg.text;
        box.appendChild(tip);
        box.appendChild(src);
    } else {
        box.textContent = `$$${seg.text}$$`;
    }
    return box;
}

function renderMathFallback(el, store, tipText) {
    el.querySelectorAll('.math-placeholder[data-math-index]').forEach((ph) => {
        const seg = store[Number(ph.dataset.mathIndex)];
        if (!seg) return;
        const block = ph.classList.contains('math-block');
        const box = buildMathFallback(seg, block, tipText);
        if (ph.dataset.offset) box.dataset.offset = ph.dataset.offset;
        ph.replaceWith(box);
    });
    store.length = 0;
}

async function renderMathBlocks(el, store, token) {
    let katex;
    try {
        katex = await ensureKaTeX();
    } catch (e) {
        console.warn('[math] KaTeX 加载失败，已显示公式源码', e);
        renderMathFallback(el, store, '公式渲染库加载失败，已显示源码');
        return;
    }
    if (token !== mathToken) return;   // 已有更新的一轮渲染，放弃本次

    el.querySelectorAll('.math-placeholder[data-math-index]').forEach((ph) => {
        const seg = store[Number(ph.dataset.mathIndex)];
        if (!seg) return;
        const block = ph.classList.contains('math-block');
        const box = document.createElement(block ? 'div' : 'span');
        box.className = block ? 'math-block' : 'math-inline';
        if (ph.dataset.offset) box.dataset.offset = ph.dataset.offset;

        try {
            // trust:false 禁止 \href / \includegraphics 等带副作用的命令；输出不含原始 HTML
            katex.render(seg.text, box, {
                displayMode: block,
                throwOnError: true,
                strict: 'ignore',
                trust: false
            });
        } catch (err) {
            const fallback = buildMathFallback(seg, block, '公式语法有误，已显示源码');
            box.className = fallback.className;
            box.title = fallback.title;
            Array.from(fallback.childNodes).forEach((node) => box.appendChild(node));
        }
        ph.replaceWith(box);
    });
    store.length = 0;
}

// 为预览中的顶层块级元素标注其在 Markdown 源文本中的字符偏移，
// 用于「双击预览 → 定位到左侧编辑位置」。
function attachSourceOffsets(el, text) {
    let tokens;
    try {
        tokens = marked.lexer(text);
    } catch (e) {
        return;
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
