/* Settings modal + mode banner for the standalone Novel Associations agent.
 *
 * Responsibilities:
 *   - On page load, query /api/novel/check_keys to determine the mode.
 *   - Show a banner in the header explaining which mode is active.
 *   - In browse-only mode, disable controls that would require an Anthropic key
 *     (single-search button, batch "Run new" runs).
 *   - Provide a modal where the user can paste keys; on save, POST to
 *     /api/novel/save_keys and re-evaluate the mode.
 *
 * Exposes a global object: window.AgentMode = { anthropic, ncbi, mode }.
 * Other scripts can listen to the "agent-mode-changed" custom event.
 */
(function () {
    'use strict';

    const overlay = document.getElementById('settings-modal-overlay');
    const openBtn = document.getElementById('open-settings-btn');
    const closeBtn = document.getElementById('settings-close-btn');
    const cancelBtn = document.getElementById('settings-cancel-btn');
    const saveBtn = document.getElementById('settings-save-btn');
    const anthropicInput = document.getElementById('anthropic-key-input');
    const ncbiInput = document.getElementById('ncbi-key-input');
    const banner = document.getElementById('mode-banner');

    function applyModeUI(modeInfo) {
        window.AgentMode = modeInfo;

        if (banner) {
            banner.classList.remove('hidden', 'mode-browse', 'mode-throttled', 'mode-full');
            if (modeInfo.mode === 'browse_only') {
                banner.classList.add('mode-browse');
                banner.innerHTML =
                    'Browse-only mode — no Anthropic key configured. ' +
                    'You can still consult the pre-computed AoU results via the Batch Upload tab. ' +
                    '<a href="#" id="banner-open-settings">Add a key</a> to run new analyses.';
            } else if (modeInfo.mode === 'live_throttled') {
                banner.classList.add('mode-throttled');
                banner.innerHTML =
                    'Live mode (throttled PubMed) — no NCBI key configured, PubMed requests are slower. ' +
                    '<a href="#" id="banner-open-settings">Add an NCBI key</a> to speed them up.';
            } else {
                banner.classList.add('mode-full');
                banner.innerHTML = 'Live mode — both API keys configured.';
            }
            const bannerLink = document.getElementById('banner-open-settings');
            if (bannerLink) {
                bannerLink.addEventListener('click', function (e) {
                    e.preventDefault();
                    openModal();
                });
            }
        }

        const singleSearchBtn = document.getElementById('header-search-btn');
        if (singleSearchBtn) {
            if (modeInfo.anthropic) {
                singleSearchBtn.disabled = false;
                singleSearchBtn.title = '';
            } else {
                singleSearchBtn.disabled = true;
                singleSearchBtn.title = 'Add an Anthropic API key in Settings to run new analyses.';
            }
        }

        document.dispatchEvent(new CustomEvent('agent-mode-changed', { detail: modeInfo }));
    }

    async function refreshMode() {
        try {
            const resp = await fetch('/api/novel/check_keys');
            if (!resp.ok) throw new Error('check_keys failed');
            const data = await resp.json();
            applyModeUI(data);
        } catch (err) {
            console.error('Failed to detect agent mode:', err);
            applyModeUI({ anthropic: false, ncbi: false, mode: 'browse_only' });
        }
    }

    function openModal() {
        if (anthropicInput) anthropicInput.value = '';
        if (ncbiInput) ncbiInput.value = '';
        overlay.classList.remove('hidden');
        setTimeout(() => { if (anthropicInput) anthropicInput.focus(); }, 50);
    }

    function closeModal() {
        overlay.classList.add('hidden');
    }

    async function saveKeys() {
        const payload = {};
        if (anthropicInput && anthropicInput.value.trim().length > 0) {
            payload.anthropic_key = anthropicInput.value.trim();
        }
        if (ncbiInput && ncbiInput.value.trim().length > 0) {
            payload.ncbi_key = ncbiInput.value.trim();
        }
        if (Object.keys(payload).length === 0) {
            closeModal();
            return;
        }

        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving...';
        try {
            const resp = await fetch('/api/novel/save_keys', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const data = await resp.json();
            if (!resp.ok) throw new Error(data.error || 'save_keys failed');
            closeModal();
            await refreshMode();
        } catch (err) {
            alert('Could not save API keys: ' + err.message);
            console.error(err);
        } finally {
            saveBtn.disabled = false;
            saveBtn.textContent = 'Save';
        }
    }

    if (openBtn) openBtn.addEventListener('click', openModal);
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    if (cancelBtn) cancelBtn.addEventListener('click', closeModal);
    if (saveBtn) saveBtn.addEventListener('click', saveKeys);
    if (overlay) {
        overlay.addEventListener('click', function (e) {
            if (e.target === overlay) closeModal();
        });
    }
    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && overlay && !overlay.classList.contains('hidden')) {
            closeModal();
        }
    });

    refreshMode();
})();
