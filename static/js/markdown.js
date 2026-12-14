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

// ===== 数学公式支持（$...$ 行内、$$...$$ 块级）=====
// 在 marked 解析阶段把公式替换成占位节点：LaTeX 里的 _、*、< 不会被当成 Markdown 语法；
// 同时 token.raw 保留原文，编辑器「双击预览定位」的偏移仍然准确。
let activeMathStore = null;

function escapeHtml(text) {
    return String(text == null ? '' : text).replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[c]);
}

function mathPlaceholderHtml(index, block, text) {
    const tag = block ? 'div' : 'span';
    const cls = block ? 'math-placeholder math-block' : 'math-placeholder math-inline';
    // 占位文本写公式源码而不是内部标识符：万一渲染被延迟或跳过，用户看到的是
    // 可理解的 $\sigma$，而不是 MATH_PLACEHOLDER_2 这种内部标记。
    const delim = block ? '$$' : '$';
    return `<${tag} class="${cls}" data-math-index="${index}">${escapeHtml(delim + text + delim)}</${tag}>`;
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
                return mathPlaceholderHtml(idx, true, token.text);
            }
        },
        {
            name: 'mathInline',
            level: 'inline',
            // startInline 钩子：让普通文本在 $ 前断开，否则行内 tokenizer 永远从段首开始匹配。
            // 先返回第一个 $：$$...$$ 会在 tokenizer 里优先按双美元号匹配。
            start(src) { return src.indexOf('$'); },
            tokenizer(src) {
                // 双美元号优先：夹在正文中间的 $$...$$
                let match = /^\$\$([^\n$`]+?)\$\$/.exec(src);
                if (match && match[1].trim()) {
                    return { type: 'mathInline', raw: match[0], text: match[1].trim() };
                }

                // 单美元号：$...$ 行内公式（允许定界符内侧有空格，如 $ \sigma $）
                // 排除 ` 避免跨越行内代码去匹配里面的 $（扩展 tokenizer 先于 codespan 执行）
                match = /^\$(?!\$)([^\n$`]+?)\$(?!\$)/.exec(src);
                if (!match) return;
                const text = match[1].trim();
                if (!text) return;
                // 防误判：金额区间 "$5 and $10" 的内层是 "5 and "，以数字开头且含空格，不当成公式
                if (/^\d/.test(text) && /\s/.test(text)) return;
                return { type: 'mathInline', raw: match[0], text };
            },
            renderer(token) {
                const idx = activeMathStore ? activeMathStore.push({ text: token.text, block: false }) - 1 : -1;
                return mathPlaceholderHtml(idx, false, token.text);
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
// 资源放在本站静态目录（/css/katex.min.css、/js/katex.min.js），不依赖外网 CDN。
// CSS 已把 20 个 woff2 字体内联为 data URI，因此现有 /css/<string> 路由即可直接提供，
// 无需新增后端路由、也无需重建 C++ 服务。
// 加载失败或公式语法错误时保留源码，避免内容凭空消失。
let katexLoading = null;

function ensureKaTeX() {
    if (window.katex) return Promise.resolve(window.katex);
    if (katexLoading) return katexLoading;

    katexLoading = new Promise((resolve, reject) => {
        const css = document.createElement('link');
        css.rel = 'stylesheet';
        css.href = '/css/katex.min.css';
        document.head.appendChild(css);

        const script = document.createElement('script');
        script.src = '/js/katex.min.js';
        script.onload = () => {
            if (!window.katex) {
                katexLoading = null;
                reject(new Error('KaTeX 加载失败'));
                return;
            }
            resolve(window.katex);
        };
        script.onerror = () => {
            css.remove();
            katexLoading = null;
            reject(new Error('KaTeX 加载失败'));
        };
        document.head.appendChild(script);
    });
    return katexLoading;
}

// 异步加载期间的轮次标记：KaTeX 未就绪时若连续输入，只渲染最后一轮
let mathToken = 0;

function renderMathIn(el, store) {
    if (!el || !store || !store.length) return;
    // KaTeX 已就绪：立即同步替换。此前用 300ms 防抖，和编辑器的 250ms 防抖叠加后，
    // 写完公式要等 500ms+ 才渲染，期间的占位符明文（MATH_PLACEHOLDER_n）会暴露给用户；
    // 且新一轮 token 会把上一轮作废，某轮被跳过后占位符就永久残留。同步渲染杜绝这两点。
    if (window.katex) {
        replaceMathPlaceholders(el, window.katex, store);
        return;
    }
    // 首次加载 KaTeX：异步加载完成后渲染，用 token 丢弃过期轮次
    const token = ++mathToken;
    ensureKaTeX().then((katex) => {
        if (token !== mathToken) return;
        replaceMathPlaceholders(el, katex, store);
    }).catch((e) => {
        console.warn('[math] KaTeX 加载失败，已显示公式源码', e);
        renderMathFallback(el, store, '公式渲染库加载失败，已显示源码');
    });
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

function replaceMathPlaceholders(el, katex, store) {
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
