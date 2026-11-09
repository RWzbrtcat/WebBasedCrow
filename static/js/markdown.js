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

// 渲染 Markdown 到指定元素，并对代码块做语法高亮。
// opts.incremental === true 时走「块级增量」路径（编辑器实时预览用）：
// 全文 innerHTML 重建要 40ms 上下（DOM 解析 + 三百多个块的重排），
// 而打字时真正变的通常只有光标所在的那一个块。
function renderMarkdownInto(el, text, opts) {
    if (opts && opts.incremental && el._blockKeys && el._blockKeys.length) {
        if (renderMarkdownIncremental(el, text)) return;
    }
    renderMarkdownFull(el, text);
}

// 全量重建（首次渲染、结构大改、增量路径判定不可靠时）
function renderMarkdownFull(el, text) {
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
            highlightCodeElement(block);
        });
    }
    attachHeadingIds(el);
    attachSourceOffsets(el, text, tokens);
    // 记下每个顶层块的身份（token.raw），供下次增量渲染判断哪些块没变
    el._blockKeys = tokens ? tokenKeys(tokens) : null;
    el._textLen = text.length;
    renderMermaidIn(el);
}

// 代码块高亮（有语言标记走记忆化；没有标记交给 highlightElement 自动识别）
function highlightCodeElement(block) {
    // Mermaid 交给图表渲染，不做代码高亮
    if (block.classList.contains('language-mermaid') || block.classList.contains('lang-mermaid')) return;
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
}

// 参与渲染的顶层 token 序列（space 只产出空白文本，不对应元素）
function tokenBlocks(tokens) {
    return tokens.filter((t) => t.type !== 'space' && t.raw);
}

function tokenKeys(tokens) {
    return tokenBlocks(tokens).map((t) => t.raw);
}

// ===== 块级增量渲染 =====
// 核心假设（与 attachSourceOffsets 一致）：第 i 个非 space token 对应第 i 个顶层元素。
// 于是「块的身份」就是 token.raw —— raw 没变，渲染结果必然逐字节相同，
// 节点可以原样留下；只有 raw 变了的块才需要重新净化 + 替换。
// ⚠️ 任何对不上号的情况（token 数与元素数不等、出现裸文本节点、净化失败）
//    一律返回 false 交给全量重建，绝不在预览里留下半新半旧的结构。
function renderMarkdownIncremental(el, text) {
    let tokens;
    let html;
    try {
        tokens = marked.lexer(text);
        html = marked.parser(tokens);
    } catch (e) {
        return false;
    }

    const blocks = tokenBlocks(tokens);
    if (!blocks.length) return false;
    if (el.children.length !== blocks.length) return false;

    const tpl = document.createElement('template');
    tpl.innerHTML = html;

    // 收集顶层元素；遇到「非空白的裸文本节点」说明 marked 输出了不在元素里的内容，退回全量
    const fresh = [];
    for (let n = tpl.content.firstChild; n; n = n.nextSibling) {
        if (n.nodeType === 1) fresh.push(n);
        else if (n.nodeType === 3 && n.nodeValue.trim()) return false;
    }
    if (fresh.length !== blocks.length) return false;

    const oldKeys = el._blockKeys;
    const prevLen = el._textLen;
    const keys = new Array(blocks.length);
    const changed = [];

    for (let i = 0; i < blocks.length; i++) {
        const key = blocks[i].raw;
        keys[i] = key;
        if (oldKeys[i] === key) continue;   // 这一块没变：DOM 节点、高亮、id 全部原样留着

        const clean = sanitizeBlockNode(fresh[i]);
        if (!clean) return false;
        changed.push(i);
        el.children[i].replaceWith(clean);
    }

    el._blockKeys = keys;
    el._textLen = text.length;
    // 正文块一个都没变：但空白 token 可能变过（多敲一个空行也会让后面所有块的偏移右移），
    // 所以只有「长度也没变」才能直接收工，否则仍要重新标注一遍偏移。
    if (!changed.length && text.length === prevLen) return true;

    // 只有新换上的块需要重做后续处理：代码高亮、标题 id、源码偏移。
    // 标题 id 与源码偏移是「全文相关」的量（同名标题去重、偏移随编辑右移），
    // 但它们只写属性、不触发重排，全文过一遍是廉价的。
    if (window.hljs) {
        for (const i of changed) {
            const node = el.children[i];
            if (node.nodeType !== 1) continue;
            const codes = node.tagName === 'PRE' && node.firstElementChild
                ? [node.firstElementChild]
                : node.querySelectorAll('pre code');
            codes.forEach((block) => { if (block.tagName === 'CODE') highlightCodeElement(block); });
        }
    }
    attachHeadingIds(el);
    attachSourceOffsets(el, text, tokens);
    renderMermaidIn(el);
    return true;
}

// 把单个块级元素按 HTML 片段净化，返回新的元素节点
function sanitizeBlockNode(node) {
    try {
        const frag = DOMPurify.sanitize(node.outerHTML, { RETURN_DOM_FRAGMENT: true });
        return frag.firstElementChild;
    } catch (e) {
        return null;
    }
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
