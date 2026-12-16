// --- Meta data fetcher ---
async function fetchUrlMetadata(url) {
    try {
        const proxyUrl = `https://api.allorigins.win/get?url=${encodeURIComponent(url)}`;
        const response = await fetch(proxyUrl);
        if (!response.ok) throw new Error('Network error');
        const data = await response.json();
        const html = data.contents;
        const parser = new DOMParser();
        const doc = parser.parseFromString(html, 'text/html');
        const title = doc.querySelector('title')?.innerText || doc.querySelector('meta[property="og:title"]')?.content || '';
        const description = doc.querySelector('meta[property="og:description"]')?.content || doc.querySelector('meta[name="description"]')?.content || '';
        const image = doc.querySelector('meta[property="og:image"]')?.content || '';
        return { title: title.trim(), description: description.trim(), image };
    } catch (e) {
        return { title: '', description: '', image: '' };
    }
}

// --- Database Module ---
const DB_NAME = 'TaskFlowDB';
const DB_VERSION = 1;
const GAS_SYNC_URL_KEY = 'taskflowGasSyncUrl';
const GAS_SYNC_API_KEY = 'taskflowGasApiKey';
const GAS_NOTIFICATION_EMAIL_KEY = 'taskflowGasNotificationEmail';
let dbInstance = null;
let taskSyncTimer = null;
let taskSyncRetryTimer = null;
let taskSyncInProgress = false;
let taskSyncPending = false;

function initDB() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = (e) => {
            const db = e.target.result;
            if (!db.objectStoreNames.contains('tasks')) {
                const store = db.createObjectStore('tasks', { keyPath: 'id' });
                store.createIndex('deadline', 'deadline', { unique: false });
                store.createIndex('completed', 'completed', { unique: false });
            }
        };
        request.onsuccess = (e) => { dbInstance = e.target.result; resolve(dbInstance); };
        request.onerror = (e) => reject(e.target.error);
    });
}
function getDB() { return dbInstance; }
function generateId() { return Date.now().toString() + '-' + Math.random().toString(36).substr(2, 9); }
function getGasSyncUrl() {
    try {
        return localStorage.getItem(GAS_SYNC_URL_KEY) || '';
    } catch (error) {
        console.warn('Unable to read the GAS sync URL from local storage.', error);
        updateGasSyncStatus('同期先を読み込めません。ブラウザーのストレージ設定を確認してください。');
        return '';
    }
}
function getGasSyncApiKey() {
    try {
        return (localStorage.getItem(GAS_SYNC_API_KEY) || '').trim();
    } catch (error) {
        console.warn('Unable to read the GAS API key from local storage.', error);
        updateGasSyncStatus('APIキーを読み込めません。ブラウザーのストレージ設定を確認してください。');
        return '';
    }
}
function getGasNotificationEmail() {
    try {
        return (localStorage.getItem(GAS_NOTIFICATION_EMAIL_KEY) || '').trim();
    } catch (error) {
        console.warn('Unable to read the GAS notification email from local storage.', error);
        updateGasSyncStatus('通知先メールアドレスを読み込めません。ブラウザーのストレージ設定を確認してください。');
        return '';
    }
}
function isValidGasSyncUrl(value) {
    try {
        const url = new URL(value);
        return url.protocol === 'https:' &&
            url.hostname === 'script.google.com' &&
            /^\/macros\/(?:u\/\d+\/)?s\/[^/]+\/exec\/?$/.test(url.pathname);
    } catch (error) {
        return false;
    }
}
function updateGasSyncStatus(message) {
    const status = document.getElementById('gas-sync-status');
    if (status) status.textContent = message;
}
function isTaskSyncNetworkAvailable(networkNavigator) {
    return !!networkNavigator && networkNavigator.onLine !== false;
}
function startTaskSyncRetry() {
    if (taskSyncRetryTimer !== null) return;
    taskSyncRetryTimer = setInterval(() => {
        if (taskSyncPending && isTaskSyncNetworkAvailable(navigator)) scheduleTaskSync();
    }, 30000);
}
function stopTaskSyncRetry() {
    if (taskSyncRetryTimer !== null) clearInterval(taskSyncRetryTimer);
    taskSyncRetryTimer = null;
}
function retryPendingTaskSync() {
    if (taskSyncPending && isTaskSyncNetworkAvailable(navigator)) scheduleTaskSync();
}
function scheduleTaskSync() {
    const url = getGasSyncUrl();
    const apiKey = getGasSyncApiKey();
    if (!url || !apiKey) return;
    if (!isValidGasSyncUrl(url)) {
        updateGasSyncStatus('保存済みのGAS URLが無効です。設定を確認してください。');
        return;
    }
    if (!isTaskSyncNetworkAvailable(navigator)) {
        taskSyncPending = true;
        startTaskSyncRetry();
        updateGasSyncStatus('オフライン中です。オンライン復帰時に自動で同期します。');
        return;
    }
    taskSyncPending = false;
    stopTaskSyncRetry();
    clearTimeout(taskSyncTimer);
    taskSyncTimer = setTimeout(() => {
        taskSyncTimer = null;
        syncTasksToGas();
    }, 300);
}
async function syncTasksToGas() {
    const url = getGasSyncUrl();
    const apiKey = getGasSyncApiKey();
    if (!url || !apiKey || !isValidGasSyncUrl(url)) return;
    if (!isTaskSyncNetworkAvailable(navigator)) {
        taskSyncPending = true;
        startTaskSyncRetry();
        return;
    }
    if (taskSyncInProgress) {
        taskSyncPending = true;
        return;
    }

    taskSyncInProgress = true;
    updateGasSyncStatus('最新のタスクを同期中...');
    let syncFailed = false;
    try {
        const tasks = await getAllTasks();
        const tasksForGas = tasks.map(t => ({
            ...t,
            images: Array.isArray(t.images) ? t.images.map(img => ({ name: img.name || '画像' })) : []
        }));
        await fetch(url, {
            method: 'POST',
            mode: 'no-cors',
            headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
            body: JSON.stringify({ apiKey, tasks: tasksForGas, notificationEmail: getGasNotificationEmail() })
        });
        updateGasSyncStatus('同期リクエストを送信しました。受信結果はGAS側で確認してください。');
    } catch (error) {
        syncFailed = true;
        taskSyncPending = true;
        startTaskSyncRetry();
        console.warn('GAS task sync failed; local tasks remain saved.', error);
        updateGasSyncStatus('同期に失敗しました。ローカルデータは保存済みです。接続復帰後に再試行します。');
    } finally {
        taskSyncInProgress = false;
        if (taskSyncPending && !syncFailed) {
            taskSyncPending = false;
            scheduleTaskSync();
        }
    }
}

function syncTasksManually() {
    const url = getGasSyncUrl();
    const apiKey = getGasSyncApiKey();
    if (!url || !apiKey) {
        updateGasSyncStatus('GAS URLとAPIキーを設定してください。');
        return;
    }
    if (!isValidGasSyncUrl(url)) {
        updateGasSyncStatus('保存済みのGAS URLが無効です。設定を確認してください。');
        return;
    }
    if (navigator.onLine === false) {
        updateGasSyncStatus('オフライン中のため同期できません。オンライン復帰後に再度お試しください。');
        return;
    }
    if (taskSyncInProgress) {
        updateGasSyncStatus('現在同期中です。完了後にもう一度お試しください。');
        return;
    }
    if (taskSyncTimer) clearTimeout(taskSyncTimer);
    taskSyncTimer = null;
    taskSyncPending = false;
    stopTaskSyncRetry();
    syncTasksToGas();
}
function calculateDate(baseDateStr, type, amount) {
    const d = baseDateStr ? new Date(baseDateStr) : new Date();
    if (type === 'days') d.setDate(d.getDate() + amount);
    else if (type === 'weeks') d.setDate(d.getDate() + (amount * 7));
    else if (type === 'months') {
        const currentDay = d.getDate();
        d.setMonth(d.getMonth() + amount);
        if (d.getDate() !== currentDay) d.setDate(0); 
    }
    const tzOffset = d.getTimezoneOffset() * 60000;
    return (new Date(d - tzOffset)).toISOString().slice(0, 16);
}
function splitDateTimeInputValue(value) {
    const match = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?$/.exec(String(value || ''));
    return match ? { date: match[1], time: match[2] || '' } : { date: '', time: '' };
}
function combineDateTimeInputValue(date, time) {
    if (!date) return '';
    return time ? date + 'T' + time : date;
}
function calculateAbsoluteDate(baseDate, recurring) {
    const d = baseDate instanceof Date ? new Date(baseDate.getTime()) : new Date(baseDate);
    if (Number.isNaN(d.getTime())) return null;
    if (recurring === 'daily') d.setUTCDate(d.getUTCDate() + 1);
    else if (recurring === 'weekly') d.setUTCDate(d.getUTCDate() + 7);
    else if (recurring === 'monthly') {
        const currentDay = d.getUTCDate();
        let targetYear = d.getUTCFullYear();
        let targetMonth = d.getUTCMonth() + 1;
        if (targetMonth > 11) {
            targetYear++;
            targetMonth = 0;
        }
        const maxDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
        d.setUTCFullYear(targetYear, targetMonth, Math.min(currentDay, maxDay));
    } else return null;
    return d;
}
function shiftDateOnlyValue(value, recurring) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return '';
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
    const year = Number(match[1]);
    const month = Number(match[2]) - 1;
    const day = Number(match[3]);
    let nextYear = year;
    let nextMonth = month;
    let nextDay = day;
    if (recurring === 'daily') {
        const next = new Date(Date.UTC(year, month, day + 1));
        nextYear = next.getUTCFullYear();
        nextMonth = next.getUTCMonth();
        nextDay = next.getUTCDate();
    } else if (recurring === 'weekly') {
        const next = new Date(Date.UTC(year, month, day + 7));
        nextYear = next.getUTCFullYear();
        nextMonth = next.getUTCMonth();
        nextDay = next.getUTCDate();
    } else if (recurring === 'monthly') {
        nextMonth++;
        if (nextMonth > 11) {
            nextMonth = 0;
            nextYear++;
        }
        nextDay = Math.min(day, new Date(Date.UTC(nextYear, nextMonth + 1, 0)).getUTCDate());
    } else return '';
    return String(nextYear).padStart(4, '0') + '-' +
        String(nextMonth + 1).padStart(2, '0') + '-' +
        String(nextDay).padStart(2, '0');
}

function getNextRecurringTask(task) {
    if (!task || !task.recurring || task.recurring === 'none') return null;
    let nextDateStr = '';
    if (task.recurring === 'daily') nextDateStr = calculateDate(task.deadline, 'days', 1);
    else if (task.recurring === 'weekly') nextDateStr = calculateDate(task.deadline, 'days', 7);
    else if (task.recurring === 'monthly') nextDateStr = calculateDate(task.deadline, 'months', 1);

    if (task.deadline && /^\d{4}-\d{2}-\d{2}$/.test(task.deadline)) {
        nextDateStr = shiftDateOnlyValue(task.deadline, task.recurring);
    }
    if (!nextDateStr) return null;

    let nextNotificationAt = '';
    if (task.notificationMode === 'custom' && task.notificationAt) {
        const shifted = calculateAbsoluteDate(task.notificationAt, task.recurring);
        if (shifted) nextNotificationAt = shifted.toISOString();
    }

    const nextExtraDates = Array.isArray(task.extraDates)
        ? task.extraDates.map(function(date) {
            if (/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return shiftDateOnlyValue(date, task.recurring);
            const shifted = calculateAbsoluteDate(date, task.recurring);
            return shifted ? toDatetimeLocalValue(shifted) : date;
        }).filter(Boolean)
        : [];

    return {
        ...task,
        id: generateId(),
        completed: false,
        deadline: nextDateStr,
        deadlineAt: /^\d{4}-\d{2}-\d{2}$/.test(nextDateStr) ? '' : new Date(nextDateStr).toISOString(),
        notificationMode: task.notificationMode || 'none',
        notificationAt: nextNotificationAt,
        extraDates: nextExtraDates
    };
}

function toDatetimeLocalValue(dateValue) {
    if (!dateValue) return '';
    const date = new Date(dateValue);
    if (Number.isNaN(date.getTime())) return '';
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function saveTask(task) {
    const db = getDB();
    if(!task.id) task.id = generateId();
    if(!task.createdAt) task.createdAt = new Date().toISOString();
    return new Promise((resolve, reject) => {
        const tx = db.transaction('tasks', 'readwrite');
        tx.objectStore('tasks').put(task);
        tx.oncomplete = () => {
            resolve(task);
            scheduleTaskSync();
        };
        tx.onerror = () => reject(tx.error || new Error('Failed to save task.'));
        tx.onabort = () => reject(tx.error || new Error('Task save was aborted.'));
    });
}
function getAllTasks() {
    const db = getDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction('tasks', 'readonly');
        const req = tx.objectStore('tasks').getAll();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('Failed to load tasks.'));
    });
}
function deleteTask(id) {
    const db = getDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction('tasks', 'readwrite');
        tx.objectStore('tasks').delete(id);
        tx.oncomplete = () => {
            resolve();
            scheduleTaskSync();
        };
        tx.onerror = () => reject(tx.error || new Error('Failed to delete task.'));
        tx.onabort = () => reject(tx.error || new Error('Task deletion was aborted.'));
    });
}
function replaceAllTasks(tasks) {
    const db = getDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction('tasks', 'readwrite');
        const store = tx.objectStore('tasks');
        store.clear();
        for (const task of tasks) {
            if (!task.id) task.id = generateId();
            if (!task.createdAt) task.createdAt = new Date().toISOString();
            store.put(task);
        }
        tx.oncomplete = () => {
            resolve();
            scheduleTaskSync();
        };
        tx.onerror = () => reject(tx.error || new Error('Failed to restore tasks.'));
        tx.onabort = () => reject(tx.error || new Error('Task restore was aborted.'));
    });
}
async function toggleTaskStatus(task) {
    task.completed = !task.completed;
    if(task.completed && task.recurring && task.recurring !== 'none') {
        const nextTask = getNextRecurringTask(task);
        if (nextTask) await saveTask(nextTask);
    }
    return saveTask(task);
}

// --- PWA Update Module ---
function setupServiceWorker() {
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('./sw.js').then(reg => {
            reg.addEventListener('updatefound', () => {
                const newWorker = reg.installing;
                newWorker.addEventListener('statechange', () => {
                    if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                        newWorker.postMessage({ action: 'skipWaiting' });
                    }
                });
            });
        }).catch(error => console.warn('Service worker registration failed.', error));
        let refreshing = false;
        navigator.serviceWorker.addEventListener('controllerchange', () => {
            if (!refreshing) { refreshing = true; window.location.reload(); }
        });
    }
}
function fetchAppVersion() {
    return fetch('sw.js', {cache: 'no-store'}).then(res => {
        if (!res.ok) throw new Error(`Version check failed: ${res.status}`);
        return res.text();
    }).then(text => {
        const match = text.match(/CACHE_NAME\s*=\s*['"]([^'"]+)['"]/);
        if (!match || !/^v-\d+$/.test(match[1])) throw new Error('The app version could not be read.');
        document.getElementById('app-version-info').innerText = `現在のバージョン: ${match[1]}`;
        return match[1];
    });
}

// --- Application Logic ---
let currentTasks = [];
let calDate = new Date();
let selectedDateStr = null;
let currentExtraDates = []; 
let currentStatStatus = null;

document.addEventListener('DOMContentLoaded', async () => {
    await initDB();
    setupUI();
    await loadTasks();
    setupServiceWorker();
    fetchAppVersion().catch(error => console.warn('Unable to read the app version.', error));
    if (getGasSyncUrl()) scheduleTaskSync();
    window.addEventListener('online', scheduleTaskSync);
    window.addEventListener('focus', retryPendingTaskSync);
    window.addEventListener('pageshow', retryPendingTaskSync);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) retryPendingTaskSync();
    });
    window.addEventListener('offline', () => {
        if (taskSyncTimer) clearTimeout(taskSyncTimer);
        taskSyncPending = true;
        startTaskSyncRetry();
        updateGasSyncStatus('オフライン中です。オンライン復帰時に自動で同期します。');
    });
    const networkConnection = navigator.connection ||
        navigator.mozConnection ||
        navigator.webkitConnection;
    if (networkConnection && typeof networkConnection.addEventListener === 'function') {
        networkConnection.addEventListener('change', scheduleTaskSync);
    }
});

// 手動更新チェック
window.handleManualUpdate = async function(btn) {
    const originalText = btn.innerHTML;
    btn.innerHTML = '🔄 更新を確認中...';
    btn.disabled = true;
    btn.style.opacity = '0.6';

    try {
        const version = await fetchAppVersion();
        if (!('serviceWorker' in navigator)) throw new Error('Service workers are not supported.');
        const reg = await navigator.serviceWorker.getRegistration() || await navigator.serviceWorker.register('./sw.js');
        await reg.update();
        alert(`バージョン ${version} を確認しました。新しいバージョンがある場合は自動的にリロードされます。`);
    } catch (err) {
        console.warn('Manual update check failed.', err);
        alert('更新の確認に失敗しました。インターネット接続を確認してください。');
    } finally {
        btn.innerHTML = originalText;
        btn.disabled = false;
        btn.style.opacity = '1';
    }
};

// データの復元
window.handleRestoreData = async function(inputElem) {
    if (!inputElem.files || inputElem.files.length === 0) return; // 選択キャンセル時

    const file = inputElem.files[0];
    const label = document.getElementById('label-restore');
    const originalLabelText = label.innerText;
    label.innerText = '⏳ 読み込み中...';
    label.style.opacity = '0.7';
    try {
        const contents = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error || new Error('File read failed.'));
            reader.onabort = () => reject(new Error('File read was aborted.'));
            reader.readAsText(file);
        });
        const tasks = JSON.parse(contents);
        if (!Array.isArray(tasks) || tasks.some(task => !task || typeof task !== 'object' || Array.isArray(task))) {
            alert('エラー: バックアップファイル（JSON）の形式が正しくありません。');
            return;
        }

        if (confirm(`読み込んだ ${tasks.length} 件のデータで復元しますか？\n※現在のデータは完全に上書き消去されます。`)) {
            await replaceAllTasks(tasks);
            await loadTasks();
            if (document.getElementById('view-stats').classList.contains('active')) updateStats();
            alert(`${tasks.length} 件のデータの復元が完了しました！`);
        }
    } catch (err) {
        console.warn('Task restore failed.', err);
        alert('ファイルの読み込みまたは復元に失敗しました。JSON形式とデータ内容を確認してください。');
    } finally {
        inputElem.value = '';
        label.innerText = originalLabelText;
        label.style.opacity = '1';
    }
};


function setupUI() {
    const updateButton = document.getElementById('btn-manual-update');
    updateButton.addEventListener('click', event => window.handleManualUpdate(event.currentTarget));
    const restoreInput = document.getElementById('input-restore');
    restoreInput.addEventListener('change', () => window.handleRestoreData(restoreInput));

    const gasUrlInput = document.getElementById('gas-sync-url');
    const gasApiKeyInput = document.getElementById('gas-sync-api-key');
    const gasNotificationEmailInput = document.getElementById('gas-notification-email');
    document.getElementById('btn-manual-gas-sync').addEventListener('click', syncTasksManually);
    const savedGasUrl = getGasSyncUrl();
    const savedGasApiKey = getGasSyncApiKey();
    const savedNotificationEmail = getGasNotificationEmail();
    gasUrlInput.value = savedGasUrl;
    gasApiKeyInput.value = savedGasApiKey;
    gasNotificationEmailInput.value = savedNotificationEmail;
    if (savedGasUrl && !isValidGasSyncUrl(savedGasUrl)) updateGasSyncStatus('保存済みのGAS URLが無効です。設定を確認してください。');
    else if (savedGasUrl && savedGasApiKey) updateGasSyncStatus('設定済み。タスクの追加・更新・削除時にバックグラウンド送信します。');
    else updateGasSyncStatus('URLとAPIキーの両方を設定すると同期します。未設定の間、タスクは外部送信されません。');

    document.getElementById('btn-save-gas-url').addEventListener('click', () => {
        const value = gasUrlInput.value.trim();
        const apiKey = gasApiKeyInput.value.trim();
        const notificationEmail = gasNotificationEmailInput.value.trim();
        gasNotificationEmailInput.value = notificationEmail;
        if (value && !isValidGasSyncUrl(value)) {
            updateGasSyncStatus('GAS Webアプリの有効な /exec URLを入力してください。');
            return alert('有効なGAS Webアプリの /exec URL（script.google.com/macros/.../exec）を入力してください。');
        }
        if (notificationEmail && !gasNotificationEmailInput.checkValidity()) {
            updateGasSyncStatus('有効な通知先メールアドレスを入力してください。');
            return alert('有効な通知先メールアドレスを入力してください。');
        }
        try {
            if (value) localStorage.setItem(GAS_SYNC_URL_KEY, value);
            else localStorage.removeItem(GAS_SYNC_URL_KEY);
            if (apiKey) localStorage.setItem(GAS_SYNC_API_KEY, apiKey);
            else localStorage.removeItem(GAS_SYNC_API_KEY);
            if (notificationEmail) localStorage.setItem(GAS_NOTIFICATION_EMAIL_KEY, notificationEmail);
            else localStorage.removeItem(GAS_NOTIFICATION_EMAIL_KEY);
            if (!value || !apiKey) {
                updateGasSyncStatus('メールアドレスを保存しました。GAS URLとAPIキーを設定すると同期します。');
                return;
            }
            updateGasSyncStatus('同期設定を保存しました。最新のタスクをバックグラウンド送信します。');
            scheduleTaskSync();
        } catch (error) {
            console.warn('Unable to save the GAS sync settings.', error);
            alert('同期設定を保存できませんでした。ブラウザーのストレージ設定を確認してください。');
        }
    });

    document.getElementById('theme-toggle').addEventListener('click', () => {
        const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
        document.documentElement.setAttribute('data-theme', isDark ? 'light' : 'dark');
    });

    document.querySelectorAll('.nav-item').forEach(btn => {
        btn.addEventListener('click', (e) => {
            document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
            document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
            const targetBtn = e.target.closest('.nav-item');
            targetBtn.classList.add('active');
            const targetId = targetBtn.dataset.target;
            document.getElementById(targetId).classList.add('active');
            if(targetId === 'view-calendar') renderCalendar();
            if(targetId === 'view-stats') updateStats();
        });
    });

    document.querySelectorAll('[data-stat-status]').forEach(button => {
        button.addEventListener('click', () => {
            const status = button.dataset.statStatus;
            currentStatStatus = currentStatStatus === status ? null : status;
            renderStatsTaskList();
        });
    });

    document.getElementById('fab-add').addEventListener('click', () => openModal());
    document.getElementById('btn-cancel').addEventListener('click', () => document.getElementById('task-modal').classList.add('hidden'));
    
    document.getElementById('btn-add-url').addEventListener('click', () => addUrlField());
    document.getElementById('btn-add-image').addEventListener('click', () => addImageField());
    document.getElementById('btn-add-subtask').addEventListener('click', () => addSubtaskField());
    document.getElementById('btn-add-extra-date').addEventListener('click', () => {
        const input = document.getElementById('extra-date-input');
        if (input.value && !currentExtraDates.includes(input.value)) {
            currentExtraDates.push(input.value);
            renderExtraDates();
            input.value = '';
        }
    });
    const notificationModeInput = document.getElementById('task-notification-mode');
    const notificationTimeGroup = document.getElementById('task-notification-time-group');
    notificationModeInput.addEventListener('change', () => {
        notificationTimeGroup.style.display = notificationModeInput.value === 'custom' ? 'block' : 'none';
    });

    document.getElementById('btn-save').addEventListener('click', async () => {
        const title = document.getElementById('task-title').value;
        if(!title) return alert('タスク名を入力してください');
        const notificationMode = notificationModeInput.value;
        const notificationAtInput = document.getElementById('task-notification-at').value;
        if (notificationMode === 'custom' && !notificationAtInput) return alert('通知日時を入力してください');
        const notificationAt = notificationMode === 'custom' ? new Date(notificationAtInput) : null;
        if (notificationAt && Number.isNaN(notificationAt.getTime())) return alert('有効な通知日時を入力してください');
        
        const subtasks = Array.from(document.querySelectorAll('.st-input')).map(input => ({
            id: input.dataset.id, title: input.value, completed: input.dataset.completed === 'true'
        })).filter(st => st.title.trim() !== '');

        const urls = Array.from(document.querySelectorAll('.url-input-item')).map(div => ({
            name: div.querySelector('.url-name').value.trim(),
            url: div.querySelector('.url-val').value.trim(),
            description: div.querySelector('.url-desc').value,
            image: div.querySelector('.url-img').value
        })).filter(u => u.url !== '');

        const images = Array.from(document.querySelectorAll('.img-input-item')).map(div => ({
            name: div.querySelector('.img-name').value.trim() || '画像',
            data: div.querySelector('.img-data').value
        })).filter(i => i.data !== '');

        const startDate = combineDateTimeInputValue(
            document.getElementById('task-start').value,
            document.getElementById('task-start-time').value
        );
        const deadline = combineDateTimeInputValue(
            document.getElementById('task-deadline').value,
            document.getElementById('task-deadline-time').value
        );
        const task = {
            id: document.getElementById('task-id').value || null,
            title, 
            startDate,
            deadline,
            deadlineAt: deadline && deadline.includes('T')
                ? new Date(deadline).toISOString()
                : '',
            notificationMode,
             notificationAt: notificationMode === 'custom' && notificationAt ? notificationAt.toISOString() : '',
            priority: document.getElementById('task-priority').value,
            recurring: document.getElementById('task-recurring').value,
            memo: document.getElementById('task-memo').value,
            completed: document.getElementById('task-id').dataset.completed === 'true',
            extraDates: currentExtraDates, urls, images, subtasks
        };
        await saveTask(task);
        document.getElementById('task-modal').classList.add('hidden');
        loadTasks();
        if (document.getElementById('view-calendar').classList.contains('active')) renderCalendar(selectedDateStr);
    });

    document.getElementById('search-input').addEventListener('input', renderTasks);
    document.getElementById('filter-status').addEventListener('change', renderTasks);
    document.getElementById('sort-select').addEventListener('change', renderTasks);
    
    const btnBackup = document.getElementById('btn-backup');
    if (btnBackup) {
        btnBackup.addEventListener('click', async () => {
            const tasks = await getAllTasks();
            if (tasks.length === 0) return alert("データがありません。");
            const blob = new Blob([JSON.stringify(tasks, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a'); a.href = url; a.download = `taskflow_backup.json`;
            document.body.appendChild(a); a.click(); document.body.removeChild(a);
        });
    }

    const btnClearAll = document.getElementById('btn-clear-all');
    if (btnClearAll) {
        btnClearAll.addEventListener('click', async () => {
            if (confirm('⚠️ すべてのデータを消去しますか？')) {
                const db = getDB();
                const tx = db.transaction('tasks', 'readwrite');
                tx.objectStore('tasks').clear();
                tx.oncomplete = () => {
                    scheduleTaskSync();
                    alert('消去しました。');
                    loadTasks();
                    updateStats();
                };
            }
        });
    }
}

function openModal(task = null, defaultDateStr = null) {
    document.getElementById('modal-title').innerText = task ? '詳細を編集' : '新しいタスク';
    document.getElementById('task-id').value = task ? task.id : '';
    document.getElementById('task-id').dataset.completed = task ? task.completed : 'false';
    document.getElementById('task-title').value = task ? task.title : '';
    const startParts = splitDateTimeInputValue(task && task.startDate);
    const startInput = document.getElementById('task-start');
    startInput.value = startParts.date;
    document.getElementById('task-start-time').value = startParts.time;
    const deadlineParts = splitDateTimeInputValue(task ? task.deadline : defaultDateStr);
    const deadlineInput = document.getElementById('task-deadline');
    deadlineInput.value = deadlineParts.date;
    document.getElementById('task-deadline-time').value = deadlineParts.time;
    document.getElementById('task-notification-mode').value = task && task.notificationMode ? task.notificationMode : 'none';
    document.getElementById('task-notification-at').value = task && task.notificationAt ? toDatetimeLocalValue(task.notificationAt) : '';
    document.getElementById('task-notification-time-group').style.display = document.getElementById('task-notification-mode').value === 'custom' ? 'block' : 'none';
    document.getElementById('task-priority').value = task ? task.priority : '2';
    document.getElementById('task-recurring').value = task && task.recurring ? task.recurring : 'none';
    document.getElementById('task-memo').value = task && task.memo ? task.memo : '';
    
    currentExtraDates = task && task.extraDates ? [...task.extraDates] : [];
    renderExtraDates();
    
    document.getElementById('urls-container').innerHTML = '';
    if (task && task.urls) task.urls.forEach(u => addUrlField(u.name, u.url, u.description, u.image));
    
    document.getElementById('images-container').innerHTML = '';
    if (task && task.images) task.images.forEach(i => addImageField(i.name, i.data));
    
    const stContainer = document.getElementById('subtasks-container');
    stContainer.innerHTML = '';
    if(task && task.subtasks) {
        task.subtasks.forEach(st => addSubtaskField(st.title, st.completed, st.id));
    }
    
    document.getElementById('task-modal').classList.remove('hidden');
}

function renderExtraDates() {
    const container = document.getElementById('extra-dates-container');
    container.replaceChildren();
    currentExtraDates.sort().forEach((dateStr, index) => {
        const div = document.createElement('div');
        div.className = 'extra-date-item';
        const span = document.createElement('span');
        span.textContent = dateStr;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn-remove-date';
        btn.textContent = '×';
        btn.onclick = () => { currentExtraDates.splice(index, 1); renderExtraDates(); };
        div.append(span, ' ', btn);
        container.appendChild(div);
    });
}

function addUrlField(name = '', url = '', description = '', image = '') {
    const container = document.getElementById('urls-container');
    const div = document.createElement('div');
    div.className = 'multi-item url-input-item';

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'btn-remove-item';
    removeBtn.textContent = '×';
    removeBtn.onclick = () => div.remove();

    const row1 = document.createElement('div');
    row1.className = 'multi-item-row';
    const label1 = document.createElement('span');
    label1.style.cssText = 'font-size: 12px; width: 40px;';
    label1.textContent = 'URL';
    const urlInput = document.createElement('input');
    urlInput.type = 'url';
    urlInput.className = 'url-val';
    urlInput.placeholder = 'https://...';
    urlInput.value = url;
    row1.append(label1, urlInput);

    const row2 = document.createElement('div');
    row2.className = 'multi-item-row';
    const label2 = document.createElement('span');
    label2.style.cssText = 'font-size: 12px; width: 40px;';
    label2.textContent = '名前';
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'url-name';
    nameInput.placeholder = 'リンクの名前';
    nameInput.value = name;
    row2.append(label2, nameInput);

    const descInput = document.createElement('input');
    descInput.type = 'hidden';
    descInput.className = 'url-desc';
    descInput.value = description;

    const imgInput = document.createElement('input');
    imgInput.type = 'hidden';
    imgInput.className = 'url-img';
    imgInput.value = image;

    div.append(removeBtn, row1, row2, descInput, imgInput);
    container.appendChild(div);
}

function compressImageFile(file, maxSide = 600, quality = 0.6) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Image read failed'));
        reader.onload = (evt) => {
            const img = new Image();
            img.onerror = () => reject(new Error('Invalid image'));
            img.onload = () => {
                let { width, height } = img;
                if (width > maxSide || height > maxSide) {
                    if (width > height) {
                        height = Math.round((height * maxSide) / width);
                        width = maxSide;
                    } else {
                        width = Math.round((width * maxSide) / height);
                        height = maxSide;
                    }
                }
                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                canvas.getContext('2d').drawImage(img, 0, 0, width, height);
                resolve(canvas.toDataURL('image/jpeg', quality));
            };
            img.src = evt.target.result;
        };
        reader.readAsDataURL(file);
    });
}

function addImageField(name = '', data = '') {
    const container = document.getElementById('images-container');
    const div = document.createElement('div');
    div.className = 'multi-item img-input-item';

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'btn-remove-item';
    removeBtn.textContent = '×';
    removeBtn.onclick = () => div.remove();

    const row1 = document.createElement('div');
    row1.className = 'multi-item-row';
    const label1 = document.createElement('span');
    label1.style.cssText = 'font-size: 12px; width: 40px;';
    label1.textContent = '名前';
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'img-name';
    nameInput.placeholder = '画像の名前';
    nameInput.value = name;
    row1.append(label1, nameInput);

    const row2 = document.createElement('div');
    row2.className = 'multi-item-row';
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.className = 'img-file';
    fileInput.accept = 'image/*';
    fileInput.style.fontSize = '12px';
    const dataInput = document.createElement('input');
    dataInput.type = 'hidden';
    dataInput.className = 'img-data';
    dataInput.value = data;
    row2.append(fileInput, dataInput);

    const preview = document.createElement('img');
    preview.className = 'attachment-preview img-preview';
    preview.style.display = data ? 'block' : 'none';
    if (data) preview.src = data;

    fileInput.addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        try {
            const compressed = await compressImageFile(file);
            dataInput.value = compressed;
            preview.src = compressed;
            preview.style.display = 'block';
        } catch (err) {
            alert('画像の読み込みに失敗しました。');
        }
    });

    div.append(removeBtn, row1, row2, preview);
    container.appendChild(div);
}

function addSubtaskField(title = '', completed = false, id = null) {
    const container = document.getElementById('subtasks-container');
    const div = document.createElement('div');
    div.className = 'subtask-item';

    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = 'サブタスクを入力...';
    input.dataset.id = id || generateId();
    input.dataset.completed = String(completed);
    input.value = title;
    input.className = 'st-input';

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn-st-del';
    delBtn.textContent = '×';
    delBtn.onclick = () => div.remove();

    div.append(input, delBtn);
    container.appendChild(div);
}

async function loadTasks() {
    currentTasks = await getAllTasks();
    renderTasks();
    if (document.getElementById('view-stats').classList.contains('active')) updateStats();
}

function applySwipeToDelete(wrapperEl, taskItemEl, task) {
    let startX = 0, currentX = 0, isDragging = false, lastMoveX = 0;

    const moveDrag = (e) => {
        if (!isDragging) return;
        currentX = (e.type.includes('touch') ? e.touches[0].clientX : e.clientX) - startX;
        lastMoveX = currentX;
        taskItemEl.style.transform = `translateX(${currentX}px)`;
        const swipeBg = wrapperEl.querySelector('.task-swipe-bg');
        if (currentX > 0) {
            swipeBg.querySelector('.left-action').style.opacity = Math.min(currentX / 60, 1);
            swipeBg.querySelector('.right-action').style.opacity = 0;
        } else {
            swipeBg.querySelector('.right-action').style.opacity = Math.min(Math.abs(currentX) / 60, 1);
            swipeBg.querySelector('.left-action').style.opacity = 0;
        }
    };
    const endDrag = async () => {
        if (!isDragging) return;
        isDragging = false;
        window.removeEventListener('mousemove', moveDrag);
        window.removeEventListener('mouseup', endDrag);
        taskItemEl.style.transition = 'transform 0.2s ease-out';
        if (Math.abs(currentX) > 80) {
            const dir = currentX > 0 ? 1 : -1;
            taskItemEl.style.transform = `translateX(${dir * window.innerWidth}px)`;
            setTimeout(async () => {
                if (confirm('本当に削除しますか？')) {
                    await deleteTask(task.id);
                    loadTasks();
                    if (document.getElementById('view-calendar').classList.contains('active')) renderCalendar(selectedDateStr);
                } else {
                    taskItemEl.style.transform = 'translateX(0)';
                }
            }, 250);
        } else {
            taskItemEl.style.transform = 'translateX(0)';
        }
    };
    const startDrag = (e) => {
        if (e.target.closest('input') || e.target.closest('a')) return;
        startX = e.type.includes('touch') ? e.touches[0].clientX : e.clientX;
        currentX = 0; lastMoveX = 0; isDragging = true;
        taskItemEl.style.transition = 'none';
        if (!e.type.includes('touch')) {
            window.addEventListener('mousemove', moveDrag);
            window.addEventListener('mouseup', endDrag);
        }
    };

    taskItemEl.addEventListener('touchstart', startDrag, { passive: true });
    taskItemEl.addEventListener('touchmove', moveDrag, { passive: true });
    taskItemEl.addEventListener('touchend', endDrag);
    taskItemEl.addEventListener('mousedown', startDrag);

    taskItemEl.addEventListener('click', (e) => {
        if (Math.abs(lastMoveX) > 10) { e.preventDefault(); return; }
        if (e.target.closest('input') || e.target.closest('a')) return;
        openModal(task);
    });
}

function renderTasks() {
    const list = document.getElementById('task-list');
    list.replaceChildren();

    let filtered = [...currentTasks];
    const search = document.getElementById('search-input').value.toLowerCase();
    const status = document.getElementById('filter-status').value;
    const sort = document.getElementById('sort-select').value;

    if (search) filtered = filtered.filter(t => t.title.toLowerCase().includes(search));
    if (status === 'active') filtered = filtered.filter(t => !t.completed);
    if (status === 'completed') filtered = filtered.filter(t => t.completed);

    filtered.sort((a, b) => {
        if (sort === 'deadline') return (a.deadline || '9999-99-99').localeCompare(b.deadline || '9999-99-99');
        if (sort === 'priority') return b.priority - a.priority;
        return new Date(b.createdAt) - new Date(a.createdAt);
    });

    if (filtered.length === 0) {
        document.getElementById('empty-state').classList.remove('hidden');
        return;
    }

    document.getElementById('empty-state').classList.add('hidden');
    filtered.forEach(task => {
        const li = document.createElement('li');
        li.className = `task-item-wrapper ${task.completed ? 'completed' : ''}`;
        const priorityIcon = task.priority == 3 ? '🔥高' : (task.priority == 2 ? '⭐中' : '🌱低');

        const swipeBg = document.createElement('div');
        swipeBg.className = 'task-swipe-bg';
        swipeBg.innerHTML = '<span class="left-action">🗑️ 削除</span><span class="right-action">🗑️ 削除</span>';

        const taskItemEl = document.createElement('div');
        taskItemEl.className = 'task-item';

        const header = document.createElement('div');
        header.className = 'task-header';

        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.className = 'task-chk';
        chk.checked = Boolean(task.completed);
        chk.addEventListener('change', async () => { await toggleTaskStatus(task); loadTasks(); });

        const content = document.createElement('div');
        content.className = 'task-content';

        const titleInput = document.createElement('input');
        titleInput.type = 'text';
        titleInput.className = 'inline-edit-title';
        titleInput.value = task.title;
        titleInput.addEventListener('change', async e => { task.title = e.target.value; await saveTask(task); });

        const meta = document.createElement('div');
        meta.className = 'task-meta';

        const dateWrapper = document.createElement('span');
        dateWrapper.className = 'inline-date-wrapper';
        dateWrapper.append('📅 ');
        const dateInput = document.createElement('input');
        dateInput.type = task.deadline && task.deadline.includes('T') ? 'datetime-local' : 'date';
        dateInput.className = 'inline-edit-date';
        dateInput.value = task.deadline || '';
        dateInput.addEventListener('change', async e => {
            task.deadline = e.target.value;
            task.deadlineAt = e.target.value && e.target.value.includes('T') ? new Date(e.target.value).toISOString() : '';
            await saveTask(task);
            loadTasks();
        });
        dateWrapper.appendChild(dateInput);

        const priorityWrapper = document.createElement('span');
        priorityWrapper.className = 'inline-date-wrapper';
        priorityWrapper.textContent = priorityIcon;

        meta.append(dateWrapper, priorityWrapper);
        content.append(titleInput, meta);
        header.append(chk, content);
        taskItemEl.appendChild(header);
        li.append(swipeBg, taskItemEl);

        applySwipeToDelete(li, taskItemEl, task);
        list.appendChild(li);
    });
}

function isTaskOnDate(task, dateStr) {
    if (task.completed) return false;
    if (task.startDate && task.deadline) {
        const startDay = task.startDate.split('T')[0];
        const endDay = task.deadline.split('T')[0];
        if (dateStr >= startDay && dateStr <= endDay) return true;
    } else if (task.deadline && task.deadline.startsWith(dateStr)) return true;
    if (task.extraDates && task.extraDates.includes(dateStr)) return true;
    return false;
}

function renderCalendar(restoreSelectedDate = null) {
    if (!restoreSelectedDate) selectedDateStr = null;
    document.getElementById('cal-month').innerText = `${calDate.getFullYear()}年 ${calDate.getMonth()+1}月`;
    document.getElementById('cal-prev').onclick = () => { calDate.setMonth(calDate.getMonth()-1); renderCalendar(); };
    document.getElementById('cal-next').onclick = () => { calDate.setMonth(calDate.getMonth()+1); renderCalendar(); };
    
    const grid = document.getElementById('calendar-grid');
    grid.replaceChildren();
    const daysInMonth = new Date(calDate.getFullYear(), calDate.getMonth()+1, 0).getDate();
    
    ['日','月','火','水','木','金','土'].forEach(wd => {
        const div = document.createElement('div');
        div.style.cssText = 'font-weight:bold; color:var(--text-secondary); padding:8px 0;';
        div.textContent = wd;
        grid.appendChild(div);
    });

    const firstDay = new Date(calDate.getFullYear(), calDate.getMonth(), 1).getDay();
    for(let i=0; i<firstDay; i++) { grid.appendChild(document.createElement('div')); }

    for(let i=1; i<=daysInMonth; i++) {
        const dateStr = `${calDate.getFullYear()}-${String(calDate.getMonth()+1).padStart(2,'0')}-${String(i).padStart(2,'0')}`;
        const hasTask = currentTasks.some(t => isTaskOnDate(t, dateStr));
        const div = document.createElement('div');
        div.className = `cal-day ${hasTask ? 'has-task' : ''}`;
        if (dateStr === selectedDateStr) div.classList.add('selected-day');
        div.textContent = i;
        
        div.onclick = () => {
            if (selectedDateStr === dateStr) { openModal(null, dateStr); return; }
            document.querySelectorAll('.cal-day').forEach(el => el.classList.remove('selected-day'));
            div.classList.add('selected-day');
            selectedDateStr = dateStr;

            const container = document.getElementById('calendar-tasks');
            container.replaceChildren();

            const heading = document.createElement('h3');
            heading.textContent = `${calDate.getMonth()+1}月${i}日の予定`;
            container.append(heading, document.createElement('br'));

            const dayTasks = currentTasks.filter(t => isTaskOnDate(t, dateStr));
            if (dayTasks.length === 0) {
                const emptyP = document.createElement('p');
                emptyP.style.color = 'var(--text-secondary)';
                emptyP.textContent = 'タスクはありません';
                container.appendChild(emptyP);
            } else {
                dayTasks.forEach(t => {
                    const timePart = (t.deadline && t.deadline.startsWith(dateStr) && t.deadline.includes('T')) ? t.deadline.split('T')[1] : '';

                    const wrapper = document.createElement('div');
                    wrapper.className = 'task-item-wrapper cal-task-wrapper';
                    wrapper.dataset.taskId = t.id;
                    wrapper.style.marginBottom = '8px';

                    const swipeBg = document.createElement('div');
                    swipeBg.className = 'task-swipe-bg';
                    swipeBg.style.borderRadius = '8px';
                    swipeBg.innerHTML = '<span class="left-action">🗑️ 削除</span><span class="right-action">🗑️ 削除</span>';

                    const taskItemEl = document.createElement('div');
                    taskItemEl.className = 'task-item';
                    taskItemEl.style.cssText = 'display:flex; flex-direction:column; align-items:flex-start;';

                    const titleDiv = document.createElement('div');
                    titleDiv.style.cssText = 'font-weight:600; width:100%; pointer-events:none;';
                    titleDiv.textContent = `${t.completed ? '✓ ' : '🟢 '}${t.title} `;

                    if (timePart) {
                        const timeSpan = document.createElement('span');
                        timeSpan.style.cssText = 'font-size: 0.8em; color: var(--text-secondary); font-weight:normal;';
                        timeSpan.textContent = timePart;
                        titleDiv.appendChild(timeSpan);
                    }

                    taskItemEl.appendChild(titleDiv);
                    wrapper.append(swipeBg, taskItemEl);
                    container.appendChild(wrapper);

                    applySwipeToDelete(wrapper, taskItemEl, t);
                });
            }

            const addBtn = document.createElement('button');
            addBtn.className = 'btn-outline full-width';
            addBtn.style.marginTop = '16px';
            addBtn.textContent = `＋ ${calDate.getMonth()+1}月${i}日にタスクを追加`;
            addBtn.onclick = () => openModal(null, dateStr);
            container.appendChild(addBtn);
        };
        grid.appendChild(div);
        if (dateStr === restoreSelectedDate) div.onclick();
    }
}

function updateStats() {
    const completed = currentTasks.filter(t => t.completed).length;
    const total = currentTasks.length;
    const active = total - completed;
    const rate = total === 0 ? 0 : Math.round((completed/total)*100);
    
    document.getElementById('stat-active').innerText = active;
    document.getElementById('stat-completed').innerText = completed;
    document.getElementById('stat-rate').innerText = `${rate}%`;
    document.getElementById('stat-progress').style.width = `${rate}%`;
    renderStatsTaskList();
}

function getRecentTasksByStatus(tasks, status, limit = 10) {
    return tasks
        .map((task, index) => ({ task, index }))
        .filter(({ task }) => status === 'completed' ? Boolean(task.completed) : status === 'active' ? !task.completed : false)
        .sort((a, b) => {
            const aTime = Date.parse(a.task.createdAt);
            const bTime = Date.parse(b.task.createdAt);
            const aTimestamp = Number.isNaN(aTime) ? 0 : aTime;
            const bTimestamp = Number.isNaN(bTime) ? 0 : bTime;
            if (aTimestamp !== bTimestamp) return bTimestamp - aTimestamp;

            const aId = String(a.task.id || '');
            const bId = String(b.task.id || '');
            const idComparison = aId.localeCompare(bId);
            if (idComparison !== 0) return idComparison;

            const titleComparison = String(a.task.title || '').localeCompare(String(b.task.title || ''));
            if (titleComparison !== 0) return titleComparison;
            return a.index - b.index;
        })
        .slice(0, limit)
        .map(({ task }) => task);
}

function renderStatsTaskList() {
    const panel = document.getElementById('stats-task-panel');
    const heading = document.getElementById('stats-task-heading');
    const list = document.getElementById('stats-task-list');
    if (!panel || !heading || !list) return;

    document.querySelectorAll('[data-stat-status]').forEach(button => {
        const selected = button.dataset.statStatus === currentStatStatus;
        button.classList.toggle('selected', selected);
        button.setAttribute('aria-expanded', selected ? 'true' : 'false');
    });

    if (!currentStatStatus) {
        panel.hidden = true;
        heading.textContent = '';
        list.replaceChildren();
        return;
    }

    panel.hidden = false;
    const statusLabel = currentStatStatus === 'completed' ? '完了済み' : '未完了';
    heading.textContent = `${statusLabel}タスク（直近10件）`;
    list.replaceChildren();

    const tasks = getRecentTasksByStatus(currentTasks, currentStatStatus, 10);
    if (tasks.length === 0) {
        const empty = document.createElement('li');
        empty.className = 'stats-task-empty';
        empty.textContent = '該当するタスクはありません';
        list.appendChild(empty);
        return;
    }

    tasks.forEach(task => {
        const item = document.createElement('li');
        item.className = 'stats-task-list-item';

        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'stats-task-button';
        button.addEventListener('click', () => openModal(task));

        const title = document.createElement('span');
        title.className = 'stats-task-title';
        title.textContent = `${task.completed ? '✓ ' : '○ '}${task.title || '無題のタスク'}`;

        const meta = document.createElement('span');
        meta.className = 'stats-task-meta';
        meta.textContent = task.deadline ? `期限 ${task.deadline.replace('T', ' ')}` : '期限なし';

        button.append(title, meta);
        item.appendChild(button);
        list.appendChild(item);
    });
}
