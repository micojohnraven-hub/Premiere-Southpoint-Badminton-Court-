import { supabase, cached, invalidateCache } from "../supabase/supabaseClient.js";
import { checkAndShowEmployeeAnnouncements, loadEmployeeAnnouncements } from "../../scripts/shared/Announcement.js";

let allReservations = [];
let activeFilter = 'all';
let activeDate = 'all';

// ─── INIT ───
document.addEventListener('DOMContentLoaded', async () => {
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
        window.location.href = "../../pages/auth/login.html";
        return;
    }

    const { data: profile } = await supabase
        .from('profiles')
        .select('role, full_name')
        .eq('id', user.id)
        .single();

    if (!profile || profile.role === 'player') {
        showAlert("Access denied. Employee only.", 'error');
        window.location.href = "../../pages/auth/login.html";
        return;
    }

    document.querySelector('.bottom-content a')?.addEventListener('click', async (e) => {
        e.preventDefault();
        await supabase.auth.signOut();
        window.location.href = "../../pages/auth/login.html";
    });

    const searchInput = document.querySelector('.search-wrapper input');
    if (searchInput) {
        searchInput.placeholder = 'Search player, court or reference no...';
        searchInput.addEventListener('input', applySearch);
    }

    document.getElementById('filterChips')?.addEventListener('click', (e) => {
        const btn = e.target.closest('.filter-chip');
        if (!btn) return;
        activeFilter = btn.dataset.filter;
        renderList();
    });

    setupDateFilter();

    await supabase.rpc('release_expired_holds');
    await renderReservations();
    await loadStats();
    await loadEmployeeAnnouncements(user.id);
    await checkAndShowEmployeeAnnouncements(user.id);
    startAutoRefresh();

    supabase
        .channel('employee-reservations-realtime')
        .on('postgres_changes',
            { event: '*', schema: 'public', table: 'reservations' },
            async () => {
                await renderReservations();
                await loadStats();
            }
        )
        .on('postgres_changes',
            { event: '*', schema: 'public', table: 'courts' },
            async () => {
                invalidateCache('courts:');
                await loadStats();
            }
        )
        .subscribe();
});

// ─── AUTO REFRESH ───
let pollTimer = null;
let isRefreshing = false;

async function runRefresh() {
    if (document.visibilityState !== 'visible') return;
    if (isAnyModalOpen()) return;
    if (isRefreshing) return;

    isRefreshing = true;
    try {
        await supabase.rpc('release_expired_holds');
        await Promise.all([
            renderReservations(true),
            loadStats()
        ]);
    } catch (err) {
        console.error("Auto refresh error:", err);
    } finally {
        isRefreshing = false;
    }
}

function handleVisibilityChange() {
    if (document.visibilityState === 'visible') {
        runRefresh();
        startPolling();
    } else {
        stopPolling();
    }
}

function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(runRefresh, 15_000);
}

function stopPolling() {
    if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
    }
}

function startAutoRefresh() {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    ['confirmModal', 'detailsModal'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;

        new MutationObserver(() => {
            if (isAnyModalOpen()) {
                stopPolling();
            } else {
                runRefresh();
                startPolling();
            }
        }).observe(el, { attributes: true, attributeFilter: ['class'] });
    });

    startPolling();
}

function isAnyModalOpen() {
    const isStandardModalOpen = ['confirmModal', 'detailsModal'].some(id => {
        const el = document.getElementById(id);
        return el?.classList.contains('show');
    });
    const isCustomDialogOpen = !!document.getElementById('_confirmDialog')
        || !!document.getElementById('_reasonDialog');

    return isStandardModalOpen || isCustomDialogOpen;
}

// ─── SESSION ───
async function getEmployeeId() {
    const { data: { session } } = await supabase.auth.getSession();
    const id = session?.user?.id ?? null;

    if (!id) {
        showAlert("Your session expired. Please log in again.", 'error');
        setTimeout(() => { window.location.href = "../../pages/auth/login.html"; }, 1500);
    }

    return id;
}

// ─── HELPERS ───
function isAwaitingSelection(r) {
    return r.status === 'pending' && !!r.expires_at;
}

function formatExpiry(expiresAt) {
    return new Date(expiresAt).toLocaleTimeString('en-US', {
        timeZone: 'Asia/Manila',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true
    });
}

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function getSafeUrl(value) {
    return value && /^https?:\/\//i.test(value) ? value : null;
}

function isDownPayment(r) {
    return r.payment_type === 'dp';
}

function getBalance(r) {
    return Math.round((Number(r.total_amount) - Number(r.amount_due_now || 0)) * 100) / 100;
}

function isBalanceDue(r) {
    return r.status === 'confirmed' && isDownPayment(r) && !r.balance_paid;
}

function getPaymentNote(r) {
    if (!isDownPayment(r)) return '';

    const due = Number(r.amount_due_now || 0);
    const balance = getBalance(r);

    if (['pending', 'pending_verification'].includes(r.status)) {
        return `<p class="booked-at" style="color:#b45309;"><i class='bx bx-pie-chart-alt-2'></i> Down payment ₱${due.toFixed(2)} (50%) · balance ₱${balance.toFixed(2)} at the counter</p>`;
    }

    if (r.status === 'confirmed') {
        return r.balance_paid
            ? `<p class="booked-at" style="color:#16a34a;"><i class='bx bx-check-circle'></i> Paid in full</p>`
            : `<p class="booked-at" style="color:#b45309;"><i class='bx bx-error-circle'></i> Balance due ₱${balance.toFixed(2)} at the counter</p>`;
    }

    return '';
}

async function promoteReservation(target, courtName) {
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    const { data: updated, error: promoteErr } = await supabase
        .from('reservations')
        .update({
            status: 'pending',
            expires_at: expiresAt
        })
        .eq('id', target.id)
        .eq('status', 'queued')
        .select('id');

    if (promoteErr || !updated || updated.length === 0) return false;

    await supabase.from('notifications').insert({
        user_id:        target.user_id,
        reservation_id: target.id,
        type:           'slot_promoted',
        title:          'You get the slot! 🎾',
        message:        `The slot for ${courtName} on ${target.reservation_date} (${target.start_time}–${target.end_time}) is now yours! Please select your payment method and complete payment within 10 minutes to secure your booking.`
    });

    return true;
}

// ─── STATS ───
async function loadStats() {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
    const nowPH = new Date().toLocaleTimeString('en-US', {
        timeZone: 'Asia/Manila',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true
    });

    function toMinutes(timeStr) {
        if (!timeStr) return 0;
        const [time, meridiem] = timeStr.trim().split(' ');
        let [h, m] = time.split(':').map(Number);
        if (meridiem === 'PM' && h !== 12) h += 12;
        if (meridiem === 'AM' && h === 12) h = 0;
        return h * 60 + m;
    }
    const nowMinutes = toMinutes(nowPH);

    const [
        { data: todayReservations },
        allCourts
    ] = await Promise.all([
        supabase.from('reservations')
            .select('court_id, status, end_time')
            .eq('reservation_date', today),

        cached('courts:active', async () => {
            const { data, error } = await supabase
                .from('courts')
                .select('id')
                .eq('is_active', true);
            if (error) throw error;
            return data || [];
        }, { ttl: 60000 }).catch(() => [])
    ]);

    if (!todayReservations) return;

    const pendingCount = todayReservations.filter(r =>
        ['pending', 'pending_verification'].includes(r.status)
    ).length;

    const playingReservations = todayReservations.filter(r => r.status === 'playing');
    const uniqueActiveCourts = new Set(playingReservations.map(r => r.court_id)).size;

    const completedCount = todayReservations.filter(r =>
        r.status === 'confirmed' && toMinutes(r.end_time) < nowMinutes
    ).length;

    const totalCount = todayReservations.filter(r =>
        ['confirmed', 'completed', 'no_show'].includes(r.status)
    ).length;

    const statCards = document.querySelectorAll('.stat-card .s-info h2');
    if (statCards[0]) statCards[0].innerText = pendingCount;
    if (statCards[1]) statCards[1].innerText = `${uniqueActiveCourts}/${allCourts?.length || 0}`;
    if (statCards[2]) statCards[2].innerText = completedCount;
    if (statCards[3]) statCards[3].innerText = totalCount;
}

// ─── FILTER / SORT HELPERS ───
const FILTERS = [
    { key: 'all',                  label: 'All active' },
    { key: 'awaiting_selection',   label: 'Awaiting selection' },
    { key: 'pending_verification', label: 'Awaiting Verification' },
    { key: 'pending',              label: 'Cash pending' },
    { key: 'confirmed',            label: 'Confirmed' },
    { key: 'queued',               label: 'Queued' },
    { key: 'no_show',              label: 'No show' },
];

const STATUS_META = {
    awaiting_selection:   { label: 'Awaiting Selection', color: '#0ea5e9' },
    pending_verification: { label: 'Awaiting Verification', color: '#f59e0b' },
    pending:              { label: 'Cash Pending',       color: '#3b82f6' },
    confirmed:            { label: 'Confirmed',          color: '#22c55e' },
    queued:               { label: 'Queued',             color: '#a855f7' },
    no_show:              { label: 'No Show',            color: '#f97316' },
};

function getGroupKey(r) {
    if (isAwaitingSelection(r)) return 'awaiting_selection';
    if (['pending', 'pending_verification'].includes(r.status)) {
        return r.payment_method !== 'Cash' ? 'pending_verification' : 'pending';
    }
    return r.status;
}

function getManilaDate(offsetDays = 0) {
    return new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000)
        .toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
}

function matchesFilter(r) {
    const key = getGroupKey(r);
    if (activeFilter === 'all') return key !== 'no_show';
    return key === activeFilter;
}

function matchesDate(r) {
    if (activeDate === 'all') return true;
    if (activeDate === 'today') return r.reservation_date === getManilaDate(0);
    if (activeDate === 'tomorrow') return r.reservation_date === getManilaDate(1);
    return r.reservation_date === activeDate;
}

function timeToMinutes(timeStr) {
    if (!timeStr) return 0;
    const [time, meridiem] = timeStr.trim().split(' ');
    let [h, m] = time.split(':').map(Number);
    if (meridiem) {
        const mer = meridiem.toUpperCase();
        if (mer === 'PM' && h !== 12) h += 12;
        if (mer === 'AM' && h === 12) h = 0;
    }
    return h * 60 + (m || 0);
}

function sortByDateTime(a, b) {
    if (a.reservation_date !== b.reservation_date) {
        return a.reservation_date < b.reservation_date ? -1 : 1;
    }
    const diff = timeToMinutes(a.start_time) - timeToMinutes(b.start_time);
    if (diff !== 0) return diff;
    return new Date(a.created_at) - new Date(b.created_at);
}

function formatDateHead(dateStr) {
    const today = getManilaDate(0);
    const tomorrow = getManilaDate(1);

    const pretty = new Date(dateStr + 'T00:00:00').toLocaleDateString('en-US', {
        weekday: 'short', month: 'short', day: 'numeric'
    });

    if (dateStr === today) return `Today · ${pretty}`;
    if (dateStr === tomorrow) return `Tomorrow · ${pretty}`;
    return pretty;
}

function applySearch() {
    const content = document.getElementById('dynamicContent');
    const query = (document.querySelector('.search-wrapper input')?.value || '').trim().toLowerCase();

    let visible = 0;
    let total = 0;

    document.querySelectorAll('.data-row').forEach(row => {
        total++;
        const haystack = (row.dataset.search || row.innerText).toLowerCase();
        const show = !query || haystack.includes(query);
        row.style.display = show ? '' : 'none';
        if (show) visible++;
    });

    if (content) {
        content.querySelectorAll('.date-head').forEach(head => {
            let hasVisibleRow = false;
            let el = head.nextElementSibling;

            while (el && !el.classList.contains('date-head')) {
                if (el.classList.contains('data-row') && el.style.display !== 'none') {
                    hasVisibleRow = true;
                    break;
                }
                el = el.nextElementSibling;
            }

            head.style.display = hasVisibleRow ? '' : 'none';
        });

        document.getElementById('searchEmpty')?.remove();

        if (query && total > 0 && visible === 0) {
            const msg = document.createElement('p');
            msg.id = 'searchEmpty';
            msg.style.cssText = 'padding:24px;text-align:center;color:#888;font-size:14px;';
            msg.textContent = `No reservations match "${query}".`;
            content.appendChild(msg);
        }
    }
}

function renderChips() {
    const wrap = document.getElementById('filterChips');
    if (!wrap) return;

    const inDate = allReservations.filter(matchesDate);

    wrap.innerHTML = FILTERS.map(f => {
        const count = inDate.filter(r => {
            const key = getGroupKey(r);
            return f.key === 'all' ? key !== 'no_show' : key === f.key;
        }).length;

        return `<button class="filter-chip ${activeFilter === f.key ? 'active' : ''}" data-filter="${f.key}">${f.label} (${count})</button>`;
    }).join('');
}

// ─── DATE FILTER ───
function setupDateFilter() {
    if (document.getElementById('dateFilterBar')) return;

    const anchor = document.getElementById('filterChips');
    const content = document.getElementById('dynamicContent');
    if (!anchor && !content) return;

    const bar = document.createElement('div');
    bar.id = 'dateFilterBar';
    bar.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:8px 0 12px;';

    bar.innerHTML = `
        <div id="dateChips" style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="filter-chip" data-date="all">All dates</button>
            <button class="filter-chip" data-date="today">Today</button>
            <button class="filter-chip" data-date="tomorrow">Tomorrow</button>
        </div>
        <input type="date" id="dateFilterInput" min="${getManilaDate(0)}"
            style="padding:6px 10px;border:1px solid #e5e7eb;border-radius:8px;font-family:inherit;font-size:13px;">
    `;

    if (anchor) {
        anchor.insertAdjacentElement('afterend', bar);
    } else {
        content.insertAdjacentElement('beforebegin', bar);
    }

    bar.querySelector('#dateChips').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-date]');
        if (!btn) return;

        activeDate = btn.dataset.date;
        bar.querySelector('#dateFilterInput').value = '';
        syncDateFilter();
        renderList();
    });

    bar.querySelector('#dateFilterInput').addEventListener('change', (e) => {
        activeDate = e.target.value || 'all';
        syncDateFilter();
        renderList();
    });

    syncDateFilter();
}

function syncDateFilter() {
    document.querySelectorAll('#dateChips [data-date]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.date === activeDate);
    });
}

// ─── RENDER RESERVATIONS ───
let currentDataString = '';

async function renderReservations(silent = false) {
    const content = document.getElementById('dynamicContent');
    if (!content) return;

    if (!silent && (!allReservations || !allReservations.length)) {
        content.innerHTML = `<p style="padding:20px;color:#888;text-align:center;">
            <i class='bx bx-loader-alt bx-spin'></i> Loading reservations...
        </p>`;
    }

    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });

    const { data, error } = await supabase
        .from('reservations')
        .select(`
            id, user_id, reservation_date, start_time, end_time,
            duration_hours, total_amount, payment_method,
            payment_type, amount_due_now, balance_paid,
            status, reference_number, payment_screenshot, court_id, created_at, expires_at,
            courts ( name ),
            profiles!reservations_user_id_fkey_profiles ( full_name, email, username )
        `)
        .gte('reservation_date', today)
        .in('status', ['pending_verification', 'pending', 'confirmed', 'queued', 'no_show'])
        .order('reservation_date', { ascending: true })
        .order('created_at', { ascending: true });

    if (error) {
        content.innerHTML = `<p style="padding:20px;color:#ef4444;text-align:center;">
            Failed to load: ${error.message}
        </p>`;
        return;
    }

    const newDataString = JSON.stringify(data);
    if (newDataString === currentDataString) return;
    currentDataString = newDataString;

    allReservations = data || [];
    renderList();
}

function renderList() {
    const content = document.getElementById('dynamicContent');
    if (!content) return;

    renderChips();
    syncDateFilter();

    if (!allReservations.length) {
        content.innerHTML = `
            <div style="padding:60px;text-align:center;color:#aaa;">
                <i class='bx bx-calendar-x' style="font-size:48px;display:block;margin-bottom:12px;"></i>
                <h3 style="margin:0 0 8px;color:#9ca3af;">No Reservations Found</h3>
                <p style="font-size:0.85rem;margin:0;">No upcoming bookings available.</p>
            </div>`;
        return;
    }

    const rows = allReservations
        .filter(matchesDate)
        .filter(matchesFilter)
        .sort(sortByDateTime);

    if (!rows.length) {
        content.innerHTML = `
            <div style="padding:60px;text-align:center;color:#aaa;">
                <i class='bx bx-filter-alt' style="font-size:48px;display:block;margin-bottom:12px;"></i>
                <h3 style="margin:0 0 8px;color:#9ca3af;">Nothing here</h3>
                <p style="font-size:0.85rem;margin:0;">No reservations match this filter or date.</p>
            </div>`;
        return;
    }

    let htmlBuffer = '';
    let lastDate = null;

    rows.forEach(item => {
        if (item.reservation_date !== lastDate) {
            lastDate = item.reservation_date;
            htmlBuffer += `<div class="date-head">${escapeHtml(formatDateHead(item.reservation_date))}</div>`;
        }
        htmlBuffer += buildRow(item);
    });

    content.innerHTML = htmlBuffer;
    applySearch();
}

function getOwnerOnlyNote(r) {
    return ['pending_verification', 'confirmed'].includes(r.status)
        ? `<p class="booked-at" style="color:#6b7280;"><i class='bx bx-lock-alt'></i> Paid reservation: only the owner can cancel</p>`
        : '';
}

function buildRow(item) {
    const playerName = item.profiles?.full_name || item.profiles?.username || item.profiles?.email || 'Unknown';
    const courtName  = item.courts?.name || `Court ${item.court_id}`;
    const initial    = playerName.charAt(0).toUpperCase();
    const bookedAt   = new Date(item.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    const meta = STATUS_META[getGroupKey(item)];
    const tag = meta
        ? `<span class="row-tag" style="color:${meta.color};background:${meta.color}18;border:1px solid ${meta.color}33;">${meta.label}</span>`
        : '';

    const refLine = item.reference_number
        ? `<p class="booked-at"><i class='bx bx-receipt'></i> Ref: ${escapeHtml(item.reference_number)}</p>`
        : '';

    const searchText = [
        playerName,
        item.profiles?.username,
        courtName,
        item.reference_number,
        item.reservation_date,
        item.start_time,
        item.end_time,
        item.payment_method
    ].filter(Boolean).join(' ').toLowerCase();

    const awaitingNote = isAwaitingSelection(item)
        ? `<p class="booked-at" style="color:#0ea5e9;"><i class='bx bx-hourglass'></i> Player must pay by ${formatExpiry(item.expires_at)}</p>`
        : '';

    return `
        <div class="data-row" id="row-${escapeHtml(item.id)}" data-search="${escapeHtml(searchText)}">
            <div class="player-info">
                <div class="avatar-text">${escapeHtml(initial)}</div>
                <div class="details">
                    <h4>${escapeHtml(playerName)}</h4>
                    <p>${escapeHtml(courtName)} | ${escapeHtml(item.reservation_date)} </br> ${escapeHtml(item.start_time)} – ${escapeHtml(item.end_time)}</p>
                    <p class="booked-at"><i class='bx bx-time-five'></i> Booked at ${bookedAt}</p>
                    ${refLine}
                    ${tag}
                    ${awaitingNote}
                    ${getPaymentNote(item)}
                    ${getOwnerOnlyNote(item)}
                </div>
            </div>
            <div class="row-actions">
                ${getActionButton(item)}
            </div>
        </div>`;
}

function getActionButton(item) {
    const eyeBtn = `<button class="btn-eye" onclick="openDetailsModal('${escapeHtml(item.id)}')">
        <i class='bx bx-show'></i>
    </button>`;

    const cancelBtn = `<button class="checkin-btn btn-cancel" onclick="cancelReservation('${escapeHtml(item.id)}')">
                <i class='bx bx-x'></i> Cancel</button>`;

    const rejectBtn = `<button class="checkin-btn btn-cancel" onclick="rejectPayment('${escapeHtml(item.id)}')">
                <i class='bx bx-x'></i> Reject</button>`;

    if (isAwaitingSelection(item)) {
        return `${eyeBtn}
            ${cancelBtn}`;
    }

    if (item.payment_method === 'Cash' && ['pending', 'pending_verification'].includes(item.status)) {
        return `${eyeBtn}
            <button class="checkin-btn btn-checkin" onclick="confirmCheckin('${escapeHtml(item.id)}')">
                <i class='bx bx-log-in'></i> Check-in (Cash)</button>
            ${item.status === 'pending' ? cancelBtn : rejectBtn}`;
    }

    if (item.status === 'pending_verification' || (item.status === 'pending' && item.payment_method !== 'Cash')) {
        return `${eyeBtn}
            <button class="checkin-btn btn-verify" onclick="verifyPayment('${escapeHtml(item.id)}')">
                <i class='bx bx-check-shield'></i> Verify Payment</button>
            ${item.status === 'pending_verification' ? rejectBtn : cancelBtn}`;
    }

    if (item.status === 'confirmed') {
        const collectBtn = isBalanceDue(item)
            ? `<button class="checkin-btn btn-checkin" onclick="collectBalance('${escapeHtml(item.id)}')">
                <i class='bx bx-money'></i> Collect Balance</button>`
            : '';

        return `${eyeBtn}
            ${collectBtn}`;
    }

    if (item.status === 'queued')
        return `${eyeBtn}
            <button class="checkin-btn btn-promote" onclick="promoteFromQueue('${escapeHtml(item.id)}')">
                <i class='bx bx-up-arrow-alt'></i> Promote</button>`;

    if (item.status === 'no_show' || item.status === 'cancelled') return eyeBtn;

    return '';
}

// ─── DETAILS MODAL ───
function openDetailsModal(id) {
    const item = allReservations.find(r => r.id === id);
    if (!item) return;

    const awaiting = isAwaitingSelection(item);

    let screenshotUrl = null;
    if (!awaiting && item.payment_screenshot) {
        if (item.payment_screenshot.startsWith('http')) {
            screenshotUrl = item.payment_screenshot;
        } else {
            const { data } = supabase.storage
                .from('payment_screenshot')
                .getPublicUrl(item.payment_screenshot);
            screenshotUrl = data?.publicUrl;
        }
    }

    screenshotUrl = getSafeUrl(screenshotUrl);

    const paymentLabel = awaiting
        ? '<span style="color:#0ea5e9;font-weight:600;">Pending (Awaiting Player Selection)</span>'
        : escapeHtml(item.payment_method);

    const expiryRow = awaiting
        ? `<div class="details-modal-row"><span>Pay Before</span><span>${formatExpiry(item.expires_at)}</span></div>`
        : '';

    const refRow = !awaiting && item.reference_number
        ? `<div class="details-modal-row"><span>Ref #</span><span>${escapeHtml(item.reference_number)}</span></div>`
        : '';

    const amountRows = isDownPayment(item)
        ? `<div class="details-modal-row"><span>Total</span><span>₱${Number(item.total_amount).toFixed(2)}</span></div>
            <div class="details-modal-row"><span>Down Payment (50%)</span><span>₱${Number(item.amount_due_now || 0).toFixed(2)}</span></div>
            <div class="details-modal-row"><span>Balance</span><span>₱${getBalance(item).toFixed(2)} ${item.balance_paid ? '(paid)' : '(due at counter)'}</span></div>`
        : `<div class="details-modal-row"><span>Amount</span><span>₱${Number(item.total_amount).toFixed(2)}</span></div>`;

    let proofBlock;
    if (awaiting) {
        proofBlock = '<p style="font-size:0.8rem;color:#0ea5e9;margin-top:12px;">Player has not selected a payment method yet.</p>';
    } else if (screenshotUrl) {
        proofBlock = `<p style="font-size:0.75rem;color:#9ca3af;margin-top:12px;">Payment Proof</p>
                   <img src="${escapeHtml(screenshotUrl)}" class="details-modal-img" onclick="window.open(this.src)">`;
    } else if (item.payment_method === 'Cash') {
        proofBlock = '<p style="font-size:0.8rem;color:#9ca3af;margin-top:12px;">Cash payment — no proof required.</p>';
    } else {
        proofBlock = '<p style="font-size:0.8rem;color:#ef4444;margin-top:12px;">No screenshot uploaded</p>';
    }

    document.getElementById('detailsModalContent').innerHTML = `
        <h3 style="margin-bottom:16px;color:#333;">Reservation Details</h3>
        <div class="details-modal-scroll" style="max-height:70vh;overflow-y:auto;padding-right:4px;">
            <div class="details-modal-row"><span>Player</span><span>${escapeHtml(item.profiles?.full_name || item.profiles?.username || 'Unknown')}</span></div>
            <div class="details-modal-row"><span>Court</span><span>${escapeHtml(item.courts?.name || `Court ${item.court_id}`)}</span></div>
            <div class="details-modal-row"><span>Date</span><span>${escapeHtml(item.reservation_date)}</span></div>
            <div class="details-modal-row"><span>Time</span><span>${escapeHtml(item.start_time)} – ${escapeHtml(item.end_time)}</span></div>
            ${amountRows}
            <div class="details-modal-row"><span>Payment</span><span>${paymentLabel}</span></div>
            ${expiryRow}
            ${refRow}
            ${proofBlock}
        </div>
    `;

    document.getElementById('detailsModal').classList.add('show');
}

function closeDetailsModal() {
    document.getElementById('detailsModal').classList.remove('show');
}

// ─── ACTIONS ───
async function verifyPayment(id) {
    const target = allReservations.find(r => r.id === id);
    const targetIsDP = !!target && isDownPayment(target);

    const verifyMessage = targetIsDP
        ? `Confirm the ₱${Number(target.amount_due_now || 0).toFixed(2)} down payment (50%) was received? The balance of ₱${getBalance(target).toFixed(2)} will be collected at the counter.`
        : "Confirm E-wallet reference verified?";

    showConfirm({
        title:       "Verify Payment",
        message:     verifyMessage,
        confirmText: "Verify",
        danger:      false,
        onConfirm:   async () => {
            const { data: res, error: fetchError } = await supabase
                .from('reservations')
                .select('user_id, coaching_request_id, payment_type, amount_due_now, total_amount, courts(name), reservation_date, start_time, end_time')
                .eq('id', id)
                .single();

            if (fetchError || !res) { showAlert("Failed to fetch reservation.", 'error'); return; }

            if (res.coaching_request_id) {
                const { data: result, error } = await supabase.rpc('verify_reservation_payment', {
                    p_reservation_id: id,
                    p_employee_id:    (await supabase.auth.getUser()).data.user.id,
                });

                if (error) { showAlert("Failed: " + error.message, 'error'); return; }

                if (result === 'slot_already_taken') {
                    showAlert("Payment noted, but this coach slot was already taken by another player. Reservation auto-declined.", 'warning');
                    await Promise.all([renderReservations(true), loadStats()]);
                    return;
                }
                if (result !== 'success') { showAlert("Unable to verify: " + result, 'error'); return; }

                showAlert("Payment verified — sent to coach for confirmation.", 'success');
                await Promise.all([renderReservations(true), loadStats()]);
                return;
            }

            const { data: result, error } = await supabase.rpc('staff_verify_reservation', {
                p_reservation_id: id
            });

            if (error) { showAlert("Failed: " + error.message, 'error'); return; }

            if (result === 'already_confirmed') {
                showAlert("This reservation was already confirmed.", 'info');
                await Promise.all([renderReservations(true), loadStats()]);
                return;
            }

            if (result !== 'success') {
                const messages = {
                    not_found:      "This reservation no longer exists.",
                    not_verifiable: "This reservation is no longer waiting for verification.",
                    not_allowed:    "Only employees can verify payments here.",
                    coach_linked:   "This is a coaching reservation. Please refresh and try again."
                };

                showAlert(messages[result] || `Unable to verify: ${result}`, 'error');
                await Promise.all([renderReservations(true), loadStats()]);
                return;
            }

            showAlert("Payment verified — reservation confirmed.", 'success');
            await Promise.all([renderReservations(true), loadStats()]);
        }
    });
}

async function collectBalance(id) {
    const target = allReservations.find(r => r.id === id);
    if (!target) return;

    showConfirm({
        title:       "Collect Balance",
        message:     `Confirm you received the remaining balance of ₱${getBalance(target).toFixed(2)} in cash at the counter?`,
        confirmText: "Balance Received",
        danger:      false,
        onConfirm:   async () => {
            const { data: result, error } = await supabase.rpc('mark_reservation_balance_paid', {
                p_reservation_id: id
            });

            if (error) { showAlert("Failed: " + error.message, 'error'); return; }

            if (result === 'already_paid') {
                showAlert("This balance was already marked as paid.", 'info');
                await renderReservations(true);
                return;
            }
            if (result === 'not_confirmed') {
                showAlert("Verify the down payment first before collecting the balance.", 'warning');
                return;
            }
            if (result !== 'success') { showAlert("Unable to update: " + result, 'error'); return; }

            showAlert("Balance received — reservation is paid in full.", 'success');

            await Promise.all([
                supabase.from('notifications').insert({
                    user_id: target.user_id,
                    title:   'Balance Received ✅',
                    message: `Your remaining balance for ${target.courts?.name || 'your court'} on ${target.reservation_date} (${target.start_time}–${target.end_time}) has been received. You're all set!`
                }),
                renderReservations(true),
                loadStats()
            ]);
        }
    });
}

async function confirmCheckin(id) {
    showConfirm({
        title:       "Confirm Check-in",
        message:     "Confirm player has paid cash at the counter?",
        confirmText: "Confirm",
        danger:      false,
        onConfirm:   async () => {
            const { data: res, error: fetchError } = await supabase
                .from('reservations')
                .select('user_id, coaching_request_id, courts(name), reservation_date, start_time, end_time, profiles(full_name)')
                .eq('id', id)
                .single();

            if (fetchError || !res) { showAlert("Failed to fetch reservation.", 'error'); return; }

            const playerName = res.profiles?.full_name || 'Player';

            if (res.coaching_request_id) {
                const employeeId = await getEmployeeId();
                if (!employeeId) return;

                const { data: result, error } = await supabase.rpc('verify_reservation_payment', {
                    p_reservation_id: id,
                    p_employee_id:    employeeId,
                });

                if (error) { showAlert("Failed: " + error.message, 'error'); return; }

                if (result === 'slot_already_taken') {
                    showAlert("Cash noted, but this coach slot was already taken by another player. Reservation auto-declined.", 'warning');
                    await Promise.all([renderReservations(true), loadStats()]);
                    return;
                }
                if (result !== 'success') { showAlert("Unable to confirm: " + result, 'error'); return; }

                showAlert(`${playerName} checked in — sent to coach for confirmation.`, 'success');
                await Promise.all([renderReservations(true), loadStats()]);
                return;
            }

            const { data: result, error } = await supabase.rpc('staff_confirm_cash', {
                p_reservation_id: id
            });

            if (error) { showAlert("Failed: " + error.message, 'error'); return; }

            if (result === 'already_confirmed') {
                showAlert("This reservation was already confirmed.", 'info');
                await Promise.all([renderReservations(true), loadStats()]);
                return;
            }

            if (result !== 'success') {
                const messages = {
                    not_found:          "This reservation no longer exists.",
                    not_confirmable:    "This reservation can no longer be confirmed as a cash payment.",
                    awaiting_selection: "The player has not selected a payment method yet.",
                    not_allowed:        "Only employees can confirm cash payments here.",
                    coach_linked:       "This is a coaching reservation. Please refresh and try again."
                };

                showAlert(messages[result] || `Unable to confirm: ${result}`, 'error');
                await Promise.all([renderReservations(true), loadStats()]);
                return;
            }

            showAlert(`${playerName} checked in.`, 'success');
            await Promise.all([renderReservations(true), loadStats()]);
        }
    });
}

// ─── REASON DIALOG ───
const CANCEL_REASONS = [
    { value: 'asked',     label: 'Player asked to cancel',      category: 'player_request' },
    { value: 'wrong',     label: 'Wrong date or time booked',   category: 'player_request' },
    { value: 'noshow',    label: 'Player did not pay or arrive', category: 'payment_timeout' },
    { value: 'duplicate', label: 'Duplicate booking',           category: 'other' },
    { value: 'other',     label: 'Other (please specify)',      category: 'other', custom: true }
];

const REJECT_REASONS = [
    { value: 'fake',      label: 'Invalid or fake screenshot',         category: 'payment_rejected' },
    { value: 'reference', label: 'Reference number not found',         category: 'payment_rejected' },
    { value: 'amount',    label: 'Amount does not match',              category: 'payment_rejected' },
    { value: 'missing',   label: 'Payment not received in E-wallet', category: 'payment_rejected' },
    { value: 'other',     label: 'Other (please specify)',             category: 'payment_rejected', custom: true }
];

function showReasonDialog({ title, intro, options, confirmText, cancelText, danger, onConfirm }) {
    document.getElementById('_reasonDialog')?.remove();

    const overlay = document.createElement('div');
    overlay.id = '_reasonDialog';
    overlay.style.cssText = `
        display:flex; position:fixed; inset:0; z-index:99999;
        background:rgba(15,23,42,0.55); align-items:center;
        justify-content:center; backdrop-filter:blur(4px);
    `;

    overlay.innerHTML = `
        <div style="background:#fff;border-radius:16px;padding:26px 24px 20px;
            width:90%;max-width:400px;box-shadow:0 20px 60px rgba(0,0,0,0.15);">
            <h3 style="margin:0 0 8px;font-size:16px;font-weight:800;color:#111827;">${escapeHtml(title)}</h3>
            <p style="font-size:13px;color:#6b7280;margin:0 0 14px;line-height:1.55;">${escapeHtml(intro)}</p>

            <label for="_reasonSelect" style="display:block;font-size:12px;font-weight:700;color:#374151;margin-bottom:6px;">Reason (required)</label>
            <select id="_reasonSelect" style="width:100%;padding:10px;border:1px solid #d1d5db;border-radius:8px;font-family:inherit;font-size:14px;">
                <option value="">Select a reason...</option>
                ${options.map(o => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`).join('')}
            </select>

            <textarea id="_reasonOther" rows="3" placeholder="Please specify the reason..."
                style="display:none;width:100%;margin-top:10px;padding:10px;border:1px solid #d1d5db;border-radius:8px;font-family:inherit;font-size:14px;resize:vertical;box-sizing:border-box;"></textarea>

            <p id="_reasonError" style="display:none;color:#ef4444;font-size:12px;margin:8px 0 0;"></p>

            <div style="display:flex;gap:10px;margin-top:18px;">
                <button id="_reasonYes" style="flex:1;padding:11px;background:${danger ? '#ef4444' : '#16a34a'};
                    color:#fff;border:none;border-radius:10px;font-size:14px;font-weight:700;
                    cursor:pointer;font-family:inherit;">${escapeHtml(confirmText)}</button>
                <button id="_reasonNo" style="flex:1;padding:11px;background:#f1f5f9;
                    color:#374151;border:none;border-radius:10px;font-size:14px;font-weight:600;
                    cursor:pointer;font-family:inherit;">${escapeHtml(cancelText)}</button>
            </div>
        </div>
    `;

    document.body.appendChild(overlay);

    const select   = overlay.querySelector('#_reasonSelect');
    const other    = overlay.querySelector('#_reasonOther');
    const errorEl  = overlay.querySelector('#_reasonError');
    const yesBtn   = overlay.querySelector('#_reasonYes');
    const close    = () => overlay.remove();

    const showError = (message) => {
        errorEl.textContent = message;
        errorEl.style.display = 'block';
    };

    select.addEventListener('change', () => {
        const chosen = options.find(o => o.value === select.value);
        other.style.display = chosen?.custom ? 'block' : 'none';
        errorEl.style.display = 'none';
        if (chosen?.custom) other.focus();
    });

    yesBtn.addEventListener('click', async () => {
        const chosen = options.find(o => o.value === select.value);

        if (!chosen) {
            showError('Please select a reason.');
            return;
        }

        const reason = chosen.custom ? other.value.trim() : chosen.label;

        if (reason.length < 3) {
            showError('Please specify the reason.');
            return;
        }

        yesBtn.disabled = true;

        try {
            await onConfirm({ category: chosen.category, reason });
        } finally {
            close();
        }
    });

    overlay.querySelector('#_reasonNo').addEventListener('click', close);
    overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
}

// ─── CANCEL & REJECT ───
async function cancelReservation(id) {
    const target = allReservations.find(r => r.id === id);

    if (target && ['pending_verification', 'confirmed'].includes(target.status)) {
        showAlert("Paid reservations can only be cancelled by the owner.", 'warning');
        return;
    }

    showReasonDialog({
        title:       "Cancel Reservation",
        intro:       "No payment has been made for this reservation. The player will be notified with the reason you give.",
        options:     CANCEL_REASONS,
        confirmText: "Cancel Reservation",
        cancelText:  "Keep Reservation",
        danger:      true,
        onConfirm:   async ({ category, reason }) => {
            const { data: result, error } = await supabase.rpc('staff_cancel_reservation', {
                p_reservation_id: id,
                p_category:       category,
                p_reason:         reason
            });

            if (error) { showAlert("Failed: " + error.message, 'error'); return; }

            if (result === 'success') {
                showAlert("Reservation cancelled. The player was notified, and any waiting player is offered the slot.", 'success');
                await Promise.all([renderReservations(true), loadStats()]);
                return;
            }

            const messages = {
                paid_admin_only: "Paid reservations can only be cancelled by the owner.",
                not_found:       "This reservation no longer exists.",
                not_cancellable: "This reservation can no longer be cancelled.",
                not_allowed:     "Only employees can cancel reservations here.",
                reason_required: "Please give a reason for cancelling.",
                invalid_category: "Please choose a valid reason."
            };

            showAlert(messages[result] || `Unable to cancel: ${result}`, 'error');

            if (['paid_admin_only', 'not_found', 'not_cancellable'].includes(result)) {
                await Promise.all([renderReservations(true), loadStats()]);
            }
        }
    });
}

async function rejectPayment(id) {
    showReasonDialog({
        title:       "Reject Payment",
        intro:       "Use this only when the payment cannot be verified. The reservation is cancelled and the player is told to contact the front desk.",
        options:     REJECT_REASONS,
        confirmText: "Reject Payment",
        cancelText:  "Back",
        danger:      true,
        onConfirm:   async ({ reason }) => {
            const { data: result, error } = await supabase.rpc('staff_reject_payment', {
                p_reservation_id: id,
                p_reason:         reason
            });

            if (error) { showAlert("Failed: " + error.message, 'error'); return; }

            if (result === 'success') {
                showAlert("Payment rejected. The player was told to contact the front desk.", 'warning');
                await Promise.all([renderReservations(true), loadStats()]);
                return;
            }

            if (result === 'already_confirmed') {
                showAlert("This reservation was already confirmed.", 'info');
                await Promise.all([renderReservations(true), loadStats()]);
                return;
            }

            const messages = {
                not_found:       "This reservation no longer exists.",
                not_rejectable:  "This reservation is no longer waiting for verification.",
                not_allowed:     "Only employees can reject payments here.",
                reason_required: "Please give a reason for rejecting."
            };

            showAlert(messages[result] || `Unable to reject: ${result}`, 'error');

            if (['not_found', 'not_rejectable'].includes(result)) {
                await Promise.all([renderReservations(true), loadStats()]);
            }
        }
    });
}

async function promoteFromQueue(id) {
    showConfirm({
        title:       "Promote from Queue",
        message:     "Promote queued player to the next active reservation?",
        confirmText: "Promote",
        danger:      false,
        onConfirm:   async () => {
            const { data: queuedRes, error: fetchError } = await supabase
                .from('reservations')
                .select('id, user_id, court_id, reservation_date, start_time, end_time, courts(name)')
                .eq('id', id)
                .single();

            if (fetchError || !queuedRes) { showAlert("Failed to fetch queued reservation.", 'error'); return; }

            const { data: activeSameSlot, error: activeError } = await supabase
                .from('reservations')
                .select('id, status')
                .eq('court_id', queuedRes.court_id)
                .eq('reservation_date', queuedRes.reservation_date)
                .eq('start_time', queuedRes.start_time)
                .eq('end_time', queuedRes.end_time)
                .in('status', ['pending', 'pending_verification', 'confirmed']);

            if (activeError) { showAlert("Failed to validate slot status.", 'error'); return; }

            if (activeSameSlot?.length > 0) {
                showAlert("This slot is still occupied. The queued player cannot be promoted yet.", 'warning');
                return;
            }

            const promoted = await promoteReservation(queuedRes, queuedRes.courts?.name || 'Court');

            if (!promoted) {
                showAlert("Could not promote this player. They may have already been promoted.", 'warning');
                await Promise.all([renderReservations(true), loadStats()]);
                return;
            }

            showAlert("Player promoted from queue.", 'success');
            await renderReservations();
        }
    });
}

// ─── CONFIRM MODAL ───
function openConfirm(type) {
    const modal      = document.getElementById('confirmModal');
    const confirmBtn = document.querySelector('.m-btn-confirm');
    modal.classList.add('show');
    confirmBtn.style.background = '';

    const actions = {
        maintenance: { title: "Report Court Issue",  text: "Flag a court for maintenance?",        fn: () => showAlert("⚠️ Court flagged.", 'warning')  },
        incident:    { title: "Log Player Incident", text: "Report behavior or equipment damage?", fn: () => showAlert("📋 Incident logged.", 'warning') },
        emergency:   { title: "⚠️ Manual Downtime",  text: "Deactivate ALL courts immediately?",
            fn: async () => {
                await supabase.from('courts').update({ is_active: false }).neq('id', 0);
                invalidateCache('courts:');
                showAlert("🔴 Emergency downtime triggered.", 'error');
                await loadStats();
            }
        },
    };

    const a = actions[type] || { title: "Confirm", text: "Proceed?", fn: () => {} };
    document.getElementById('modalTitle').innerText = a.title;
    document.getElementById('modalText').innerText  = a.text;
    if (type === 'emergency') confirmBtn.style.background = '#ef4444';
    confirmBtn.onclick = () => { a.fn(); closeConfirm(); };
}

function closeConfirm() {
    document.getElementById('confirmModal')?.classList.remove('show');
    document.querySelector('.m-btn-confirm').style.background = '';
}

// ─── SHOW CONFIRM ───
function showConfirm({ title, message, confirmText, danger, onConfirm }) {
    document.getElementById("_confirmDialog")?.remove();

    const overlay = document.createElement("div");
    overlay.id = "_confirmDialog";
    overlay.style.cssText = `
        display:flex; position:fixed; inset:0; z-index:99999;
        background:rgba(15,23,42,0.55); align-items:center;
        justify-content:center; backdrop-filter:blur(4px);
    `;

    overlay.innerHTML = `
        <div style="background:#fff;border-radius:16px;padding:28px 24px 20px;
            width:90%;max-width:380px;box-shadow:0 20px 60px rgba(0,0,0,0.15);">
            <h3 style="margin:0 0 8px;font-size:16px;font-weight:800;color:#111827;">${title}</h3>
            <p style="font-size:14px;color:#6b7280;margin:0 0 20px;line-height:1.55;">${message}</p>
            <div style="display:flex;gap:10px;">
                <button id="_confirmYes" style="flex:1;padding:11px;background:${danger ? '#ef4444' : '#16a34a'};
                    color:#fff;border:none;border-radius:10px;font-size:14px;font-weight:700;
                    cursor:pointer;font-family:inherit;">${confirmText}</button>
                <button id="_confirmNo" style="flex:1;padding:11px;background:#f1f5f9;
                    color:#374151;border:none;border-radius:10px;font-size:14px;font-weight:600;
                    cursor:pointer;font-family:inherit;">Cancel</button>
            </div>
        </div>
    `;

    document.body.appendChild(overlay);

    const close = () => overlay.remove();
    overlay.querySelector("#_confirmYes").addEventListener("click", () => { close(); onConfirm(); });
    overlay.querySelector("#_confirmNo").addEventListener("click", close);
    overlay.addEventListener("click", e => { if (e.target === overlay) close(); });
}

// ─── TOAST / ALERT ───
function showAlert(message, type = 'info') {
    const feed = document.getElementById('alertFeed');
    if (feed) {
        const colors = { success: '#22c55e', warning: '#f59e0b', error: '#ef4444', info: '#3b82f6' };
        const color  = colors[type] || colors.info;
        const el     = document.createElement('div');
        el.style.cssText = `font-size:12px;color:${color};padding:6px 10px;border-radius:6px;
            background:${color}18;margin-bottom:6px;border-left:3px solid ${color};`;
        el.innerText = `[${new Date().toLocaleTimeString()}] ${message}`;
        feed.prepend(el);
        feed.querySelector('p')?.remove();
        setTimeout(() => el.remove(), 15000);
    }

    const toastColors = { success: '#16a34a', warning: '#f59e0b', error: '#ef4444', info: '#3b82f6' };
    const old = document.getElementById("globalToast");
    if (old) old.remove();
    const toast = document.createElement("div");
    toast.id = "globalToast";
    toast.textContent = message;
    toast.style.cssText = `
        position:fixed;top:20px;right:20px;
        background:${toastColors[type] || toastColors.info};
        color:white;padding:12px 16px;border-radius:10px;
        box-shadow:0 10px 25px rgba(0,0,0,0.15);
        z-index:99999;font-size:14px;font-weight:600;max-width:320px;
    `;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 3500);
}

// ─── EXPORTS ───
window.openConfirm       = openConfirm;
window.closeConfirm      = closeConfirm;
window.verifyPayment     = verifyPayment;
window.collectBalance    = collectBalance;
window.confirmCheckin    = confirmCheckin;
window.cancelReservation = cancelReservation;
window.rejectPayment     = rejectPayment;
window.promoteFromQueue  = promoteFromQueue;
window.openDetailsModal  = openDetailsModal;
window.closeDetailsModal = closeDetailsModal;