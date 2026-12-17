// ============================================
// 文件存储面板：头像菜单 → 文件存储
// 登录后按管理员隔离：上传 / 下载 / 删除文件
// 本脚本在所有引入 auth.js 的页面加载，DOM 首次打开时才创建。
// ============================================
(function () {
    const API_BASE = '/api/files';
    let overlay = null;
    let listEl = null;
    let countEl = null;
    let statusEl = null;
    let dropzone = null;
    let fileInput = null;
    let busy = false;

    function escapeHtml(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[c]);
    }

    function formatSize(bytes) {
        const n = Number(bytes) || 0;
        if (n < 1024) return n + ' B';
        if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
        return (n / 1024 / 1024).toFixed(1) + ' MB';
    }

    function setStatus(text, isError) {
        if (!statusEl) return;
        statusEl.textContent = text || '';
        statusEl.hidden = !text;
        statusEl.classList.toggle('is-error', !!isError);
    }

    function ensureDom() {
        if (overlay) return;

        overlay = document.createElement('div');
        overlay.className = 'file-modal-overlay';
        overlay.hidden = true;
        overlay.innerHTML = `
            <div class="file-modal" role="dialog" aria-modal="true" aria-labelledby="fileModalTitle">
                <div class="file-modal-header">
                    <h3 id="fileModalTitle">文件存储</h3>
                    <button type="button" class="file-modal-close" aria-label="关闭文件存储">×</button>
                </div>
                <div class="file-modal-body">
                    <div class="file-dropzone" tabindex="0" role="button" aria-label="选择文件上传">
                        <span class="file-dropzone-icon" aria-hidden="true">↑</span>
                        <p class="file-dropzone-title">点击选择文件，或拖拽到此处上传</p>
                        <p class="file-dropzone-hint">支持多文件，单个不超过 50MB</p>
                    </div>
                    <input type="file" class="file-input" multiple hidden>
                    <div class="file-status" hidden></div>
                    <div class="file-list-head">
                        <span>我的文件</span>
                        <span class="file-list-count"></span>
                    </div>
                    <ul class="file-list"></ul>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);

        listEl = overlay.querySelector('.file-list');
        countEl = overlay.querySelector('.file-list-count');
        statusEl = overlay.querySelector('.file-status');
        dropzone = overlay.querySelector('.file-dropzone');
        fileInput = overlay.querySelector('.file-input');

        overlay.querySelector('.file-modal-close').addEventListener('click', close);
        overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

        dropzone.addEventListener('click', () => { if (!busy) fileInput.click(); });
        dropzone.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                if (!busy) fileInput.click();
            }
        });
        ['dragenter', 'dragover'].forEach((type) => {
            dropzone.addEventListener(type, (e) => {
                e.preventDefault();
                dropzone.classList.add('is-dragover');
            });
        });
        ['dragleave', 'drop'].forEach((type) => {
            dropzone.addEventListener(type, (e) => {
                e.preventDefault();
                dropzone.classList.remove('is-dragover');
            });
        });
        dropzone.addEventListener('drop', (e) => {
            const files = e.dataTransfer && e.dataTransfer.files;
            if (files && files.length) uploadFiles(files);
        });
        fileInput.addEventListener('change', () => {
            const files = fileInput.files;
            if (files && files.length) uploadFiles(files);
            fileInput.value = '';
        });

        listEl.addEventListener('click', (e) => {
            const del = e.target.closest('.file-delete');
            if (!del) return;
            const row = del.closest('.file-row');
            const name = row && row.dataset.name ? row.dataset.name : '该文件';
            if (!window.confirm('确定删除「' + name + '」吗？删除后无法恢复。')) return;
            deleteFile(Number(del.dataset.id));
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && overlay && !overlay.hidden) close();
        });
    }

    function open() {
        ensureDom();
        overlay.hidden = false;
        setStatus('');
        loadFiles();
    }

    function close() {
        if (!overlay || overlay.hidden) return;
        overlay.hidden = true;
        setStatus('');
    }

    async function api(url, options) {
        const res = await fetch(url, options || {});
        if (res.status === 401) {
            close();
            window.location.href = '/login';
            throw new Error('登录已过期');
        }
        let data;
        try { data = await res.json(); } catch (e) { throw new Error('服务器返回异常'); }
        if (!res.ok || !data || !data.success) {
            throw new Error((data && data.message) || '操作失败');
        }
        return data;
    }

    async function loadFiles() {
        if (!listEl) return;
        listEl.innerHTML = '<li class="file-empty">加载中…</li>';
        countEl.textContent = '';
        try {
            const data = await api(API_BASE);
            const files = Array.isArray(data.files) ? data.files : [];
            countEl.textContent = files.length ? files.length + ' 个文件' : '';
            if (!files.length) {
                listEl.innerHTML = '<li class="file-empty">还没有文件，上传一个试试</li>';
                return;
            }
            listEl.innerHTML = files.map((f) => `
                <li class="file-row" data-name="${escapeHtml(f.name)}">
                    <span class="file-icon" aria-hidden="true">${fileIcon(f.name)}</span>
                    <span class="file-info">
                        <span class="file-name" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</span>
                        <span class="file-meta">${formatSize(f.size)} · ${escapeHtml(f.created_at || '')}</span>
                    </span>
                    <span class="file-actions">
                        <a class="file-download" href="${API_BASE}/${Number(f.id)}/download" download="${escapeHtml(f.name)}" title="下载">下载</a>
                        <button type="button" class="file-delete" data-id="${Number(f.id)}" title="删除">删除</button>
                    </span>
                </li>
            `).join('');
        } catch (e) {
            listEl.innerHTML = '<li class="file-empty">无法加载文件列表</li>';
            setStatus(e.message, true);
        }
    }

    function fileIcon(name) {
        const ext = String(name || '').split('.').pop().toLowerCase();
        if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(ext)) return '▧';
        if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return '▣';
        if (['txt', 'md', 'doc', 'docx', 'pdf'].includes(ext)) return '▤';
        return '▢';
    }

    async function uploadFiles(files) {
        if (busy) return;
        const list = Array.from(files);
        if (!list.length) return;
        busy = true;
        dropzone.classList.add('is-busy');
        dropzone.querySelector('.file-dropzone-title').textContent = '上传中…';

        let succeeded = 0;
        let lastError = '';
        for (const file of list) {
            try {
                const form = new FormData();
                form.append('file', file, file.name);
                await api(API_BASE, { method: 'POST', body: form });
                succeeded += 1;
            } catch (e) {
                lastError = file.name + '：' + e.message;
            }
        }

        dropzone.classList.remove('is-busy');
        dropzone.querySelector('.file-dropzone-title').textContent = '点击选择文件，或拖拽到此处上传';
        busy = false;

        if (succeeded) setStatus('已上传 ' + succeeded + ' 个文件');
        if (lastError) setStatus((succeeded ? '部分成功。' : '') + lastError, true);
        await loadFiles();
    }

    async function deleteFile(id) {
        try {
            await api(API_BASE + '/' + Number(id), { method: 'DELETE' });
            setStatus('文件已删除');
            await loadFiles();
        } catch (e) {
            setStatus(e.message, true);
        }
    }

    window.__blogFiles = { open: open, close: close };
})();
