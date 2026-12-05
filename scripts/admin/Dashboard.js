import { supabase } from "../supabase/supabaseClient.js";

let currentNavDate = new Date();
let specialEvents = {};
let activeAction = null;
let selectedDateKey = "";

const CATEGORY_LABELS = {
    management: "Cancelled by management",
    coach_declined: "Declined by coach",
    medical_approved: "Medical emergency, approved",
    player_request: "Player request",
    reschedule_request: "Reschedule request",
    payment_timeout: "Payment not received in time",
    payment_rejected: "Payment rejected",
    other: "Other"
};

const ROLE_LABELS = {
    business_admin: "Business admin",
    employee: "Employee",
    coach: "Coach",
    player: "Player",
    system: "System"
};

document.addEventListener('DOMContentLoaded', () => {
    initCalendar();
    loadDashboardStats();
    loadTodaysSchedule();
    loadCancelledToday();
    loadSpecialEvents();
    setupAdminEventListeners();
    listenToRealtimeChanges();
});

// ─── HELPERS ───
function prettifyLabel(value) {
    if (!value) return "";
    const text = String(value).replace(/_/g, " ");
    return text.charAt(0).toUpperCase() + text.slice(1);
}

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function getManilaToday() {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
}

function timeToMinutes(timeStr) {
    if (!timeStr) return 0;

    const [time, meridiem] = timeStr.trim().split(' ');
    let [h, m] = time.split(':').map(Number);

    if (meridiem) {
        const period = meridiem.toUpperCase();
        if (period === 'PM' && h !== 12) h += 12;
        if (period === 'AM' && h === 12) h = 0;
    }

    return h * 60 + (m || 0);
}

// ─── REALTIME ───
function listenToRealtimeChanges() {
    supabase
        .channel('dashboard-reservations-realtime')
        .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'reservations' },
            () => {
                loadTodaysSchedule();
                loadCancelledToday();
                loadDashboardStats();
            }
        )
        .subscribe();

    supabase
        .channel('dashboard-courts-realtime')
        .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'courts' },
            () => {
                loadTodaysSchedule();
                loadDashboardStats();
            }
        )
        .subscribe();
}

// ─── DASHBOARD STATS ───
async function loadDashboardStats() {
    const todayStr = getManilaToday();

    const { data: courts } = await supabase.from('courts').select('id, is_active');
    const activeCourtsList = (courts || []).filter(c => c.is_active);
    const totalActiveCourts = activeCourtsList.length;

    const { data: playingNow } = await supabase
        .from('reservations')
        .select('court_id')
        .eq('reservation_date', todayStr)
        .eq('status', 'playing');

    const courtsInUse = new Set((playingNow || []).map(r => r.court_id)).size;
    const occupancyPct = totalActiveCourts > 0 ? Math.round((courtsInUse / totalActiveCourts) * 100) : 0;

    document.getElementById('statOccupancy').innerText = `${occupancyPct}%`;
    document.getElementById('statActiveCourts').innerText = `${courtsInUse} / ${totalActiveCourts}`;
    document.getElementById('statAvailableSlots').innerText = `${totalActiveCourts - courtsInUse} available slots`;

    const { data: players } = await supabase.from('profiles').select('id, created_at').eq('role', 'player');
    const rows = players || [];

    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);
    const newThisMonth = rows.filter(p => new Date(p.created_at) >= startOfMonth).length;

    document.getElementById('statTotalPlayers').innerText = rows.length;
    document.getElementById('statNewPlayersTrend').innerText = `+${newThisMonth} joined this month`;
}

// ─── TODAY'S SCHEDULE ───
async function loadTodaysSchedule() {
    const container = document.getElementById('todaysScheduleList');
    if (!container) return;

    const todayStr = getManilaToday();

    const { data: courts } = await supabase.from('courts').select('id, name');
    const courtNameById = {};
    (courts || []).forEach(c => courtNameById[c.id] = c.name);

    const { data: reservations, error } = await supabase
        .from('reservations')
        .select('court_id, start_time, end_time, status, profiles(full_name)')
        .eq('reservation_date', todayStr)
        .neq('status', 'cancelled');

    if (error) {
        console.error('Schedule fetch error:', error);
        container.innerHTML = '<p class="schedule-empty">Unable to load schedule.</p>';
        return;
    }

    const rows = (reservations || [])
        .slice()
        .sort((a, b) => timeToMinutes(a.start_time) - timeToMinutes(b.start_time));

    if (rows.length === 0) {
        container.innerHTML = '<p class="schedule-empty">No bookings scheduled for today.</p>';
        return;
    }

    container.innerHTML = rows.map(r => `
        <div class="schedule-item status-${escapeHtml(r.status)}">
            <div class="schedule-time">
                <span>${escapeHtml(r.start_time)}</span>
                <small>${escapeHtml(r.end_time)}</small>
            </div>
            <div class="schedule-details">
                <p><strong>${escapeHtml(courtNameById[r.court_id] || 'Court')}</strong></p>
                <span>${escapeHtml(r.profiles?.full_name || 'Unknown player')}</span>
            </div>
            <span class="status-badge">${escapeHtml(formatStatus(r.status))}</span>
        </div>
    `).join('');
}

function formatStatus(status) {
    return status.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

// ─── CANCELLED TODAY ───
function buildCancelledItem(r, todayStr) {
    const player = r.profiles?.full_name || r.profiles?.username || 'Unknown player';
    const court = r.courts?.name || `Court ${r.court_id}`;
    const category = CATEGORY_LABELS[r.cancellation_category] || prettifyLabel(r.cancellation_category) || 'Cancelled';
    const role = ROLE_LABELS[r.cancelled_by_role] || prettifyLabel(r.cancelled_by_role) || 'Unknown';

    const when = r.cancelled_at
        ? new Date(r.cancelled_at).toLocaleTimeString('en-US', {
            timeZone: 'Asia/Manila',
            hour: 'numeric',
            minute: '2-digit',
            hour12: true
        })
        : '';

    const slotDate = r.reservation_date === todayStr
        ? 'Today'
        : new Date(`${r.reservation_date}T00:00:00`).toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric'
        });

    return `
        <div style="padding:10px 12px;border-radius:8px;background:#fafafa;border:1px solid #f0f0f0;border-left:3px solid #ef4444;">
            <div style="display:flex;justify-content:space-between;gap:8px;">
                <strong style="font-size:13px;color:#111827;">${escapeHtml(player)}</strong>
                <span style="font-size:11px;color:#6b7280;white-space:nowrap;">${escapeHtml(when)}</span>
            </div>
            <div style="font-size:12px;color:#6b7280;margin-top:2px;">
                ${escapeHtml(court)} · ${escapeHtml(slotDate)} · ${escapeHtml(r.start_time)} – ${escapeHtml(r.end_time)}
            </div>
            <div style="margin-top:6px;">
                <span style="font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;background:#fee2e2;color:#b91c1c;border:1px solid #fca5a5;">
                    ${escapeHtml(category)}
                </span>
            </div>
            <div style="font-size:12px;color:#4b5563;margin-top:6px;line-height:1.5;word-break:break-word;">
                ${escapeHtml(r.cancellation_reason || '')}
            </div>
            <div style="font-size:11px;color:#9ca3af;margin-top:4px;">By ${escapeHtml(role)}</div>
        </div>
    `;
}

async function loadCancelledToday() {
    const list = document.getElementById('cancelledList');
    const countEl = document.getElementById('cancelledCount');
    if (!list) return;

    const todayStr = getManilaToday();
    const dayStart = new Date(`${todayStr}T00:00:00+08:00`);
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);

    const { data, error } = await supabase
        .from('reservations')
        .select(`
            id,
            court_id,
            reservation_date,
            start_time,
            end_time,
            cancellation_category,
            cancellation_reason,
            cancelled_by_role,
            cancelled_at,
            courts(name),
            profiles(full_name, username)
        `)
        .eq('status', 'cancelled')
        .not('cancellation_reason', 'is', null)
        .gte('cancelled_at', dayStart.toISOString())
        .lt('cancelled_at', dayEnd.toISOString())
        .order('cancelled_at', { ascending: false });

    if (error) {
        console.error('Cancelled today fetch error:', error);
        if (countEl) countEl.innerText = '0';
        list.innerHTML = '<p class="schedule-empty">Cancellation records are not available yet.</p>';
        return;
    }

    const rows = data || [];

    if (countEl) countEl.innerText = rows.length;

    if (rows.length === 0) {
        list.innerHTML = '<p class="schedule-empty">No cancellations today.</p>';
        return;
    }

    list.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:8px;">
            ${rows.map(r => buildCancelledItem(r, todayStr)).join('')}
        </div>
    `;
}

// ─── CALENDAR ───
function initCalendar() {
    const grid = document.getElementById('calGrid');
    const label = document.getElementById('calMonth');
    if (!grid || !label) return;

    const year = currentNavDate.getFullYear();
    const month = currentNavDate.getMonth();

    label.innerText = currentNavDate.toLocaleString('default', { month: 'long', year: 'numeric' });

    const firstDayIndex = new Date(year, month, 1).getDay();
    const lastDay = new Date(year, month + 1, 0).getDate();

    const headers = Array.from(grid.querySelectorAll('.day-name'));
    grid.innerHTML = '';
    headers.forEach(h => grid.appendChild(h));

    for (let i = 0; i < firstDayIndex; i++) {
        grid.appendChild(document.createElement('div'));
    }

    for (let i = 1; i <= lastDay; i++) {
        const dayDiv = document.createElement('div');
        dayDiv.innerText = i;
        dayDiv.classList.add('cal-day');

        const dateKey = `${year}-${(month + 1).toString().padStart(2, '0')}-${i.toString().padStart(2, '0')}`;
        const today = new Date();

        if (i === today.getDate() && month === today.getMonth() && year === today.getFullYear()) {
            dayDiv.classList.add('cal-today');
        }

        if (specialEvents[dateKey]) {
            dayDiv.classList.add('has-event');
            dayDiv.title = specialEvents[dateKey].title;
        }

        dayDiv.onclick = () => openEventModal(dateKey);
        grid.appendChild(dayDiv);
    }
}

function changeMonth(delta) {
    currentNavDate.setMonth(currentNavDate.getMonth() + delta);
    initCalendar();
}

function openEventModal(dateKey) {
    selectedDateKey = dateKey;
    const modal = document.getElementById('eventModal');
    const deleteBtn = document.getElementById('btnDeleteEvent');

    document.getElementById('eventDateDisplay').innerText = `Date: ${dateKey}`;

    if (specialEvents[dateKey]) {
        document.getElementById('eventTitle').value = specialEvents[dateKey].title;
        document.getElementById('eventDesc').value = specialEvents[dateKey].desc;
        deleteBtn.style.display = "block";
    } else {
        document.getElementById('eventTitle').value = "";
        document.getElementById('eventDesc').value = "";
        deleteBtn.style.display = "none";
    }

    modal.style.display = 'flex';
    setTimeout(() => modal.classList.add('show'), 10);
}

function closeEventModal() {
    const modal = document.getElementById('eventModal');
    modal.classList.remove('show');
    setTimeout(() => modal.style.display = 'none', 300);
}

// ─── SPECIAL EVENTS (persisted to Supabase) ───
async function loadSpecialEvents() {
    const { data, error } = await supabase
        .from('special_events')
        .select('event_date, title, description');

    if (error) {
        console.error('Failed to load special events:', error);
        return;
    }

    specialEvents = {};
    (data || []).forEach(row => {
        specialEvents[row.event_date] = { title: row.title, desc: row.description || '' };
    });

    initCalendar();
}

async function saveSpecialEvent() {
    const title = document.getElementById('eventTitle').value.trim();
    const desc = document.getElementById('eventDesc').value.trim();

    if (!title) {
        alert("Please enter an event title.");
        return;
    }

    const { data: { user } } = await supabase.auth.getUser();

    const { error } = await supabase
        .from('special_events')
        .upsert({
            event_date: selectedDateKey,
            title,
            description: desc,
            created_by: user?.id || null,
            updated_at: new Date().toISOString(),
        }, { onConflict: 'event_date' });

    if (error) {
        console.error(error);
        showAdminNotification("Failed to save event: " + error.message);
        return;
    }

    specialEvents[selectedDateKey] = { title, desc };
    showAdminNotification(`Event "${title}" saved!`);
    initCalendar();
    closeEventModal();
}

async function deleteSpecialEvent() {
    if (!specialEvents[selectedDateKey]) return;
    const title = specialEvents[selectedDateKey].title;

    const { error } = await supabase
        .from('special_events')
        .delete()
        .eq('event_date', selectedDateKey);

    if (error) {
        console.error(error);
        showAdminNotification("Failed to delete event: " + error.message);
        return;
    }

    delete specialEvents[selectedDateKey];
    showAdminNotification(`Event "${title}" deleted.`);
    initCalendar();
    closeEventModal();
}

// ─── OPERATIONS / CONFIRM MODAL ───
function openConfirm(type) {
    activeAction = type;
    const modal = document.getElementById('confirmModal');

    if (type === 'ops') {
        document.getElementById('modalTitle').innerText = "Update Operations";
        document.getElementById('modalText').innerText = "Apply these new operating hours to all court bookings?";
    }

    modal.style.display = 'flex';
    setTimeout(() => modal.classList.add('show'), 10);
}

function closeConfirm() {
    const modal = document.getElementById('confirmModal');
    modal.classList.remove('show');
    setTimeout(() => {
        modal.style.display = 'none';
        activeAction = null;
    }, 300);
}

async function handleConfirm() {
    if (activeAction === 'ops') {
        const success = await saveOperatingHours();
        if (success) showAdminNotification("Facility schedule updated successfully!");
    }
    closeConfirm();
}

function setupAdminEventListeners() {
    const confirmBtn = document.getElementById('modalConfirmBtn');
    if (confirmBtn) confirmBtn.addEventListener('click', handleConfirm);

    window.addEventListener('click', (e) => {
        if (e.target.classList.contains('modal-overlay')) {
            closeConfirm();
            closeEventModal();
        }
    });
}

function showAdminNotification(message) {
    const notification = document.createElement('div');
    notification.style.cssText = `
        position: fixed; bottom: 20px; right: 20px; 
        background: var(--primary-color); color: white; 
        padding: 12px 25px; border-radius: 8px; 
        box-shadow: 0 4px 12px rgba(0,0,0,0.15); 
        z-index: 10000; animation: slideUp 0.3s ease-out;
        font-weight: 500; font-size: 14px;
    `;
    notification.innerText = message;
    document.body.appendChild(notification);

    setTimeout(() => {
        notification.style.opacity = '0';
        notification.style.transition = '0.5s';
        setTimeout(() => notification.remove(), 500);
    }, 3000);
}

window.changeMonth = changeMonth;
window.openConfirm = openConfirm;
window.closeConfirm = closeConfirm;
window.saveSpecialEvent = saveSpecialEvent;
window.deleteSpecialEvent = deleteSpecialEvent;
window.closeEventModal = closeEventModal;