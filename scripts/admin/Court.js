import { supabase } from "../../scripts/supabase/supabaseClient.js";
import { saveLog } from "../../scripts/sysAdmin/sysLogs.js";

let activeAction = null;
let pendingDowntimeCourtId = null;
let currentFilter = "";

// ─── RESERVATION STATE ───
let reservationFilter = "active";
let reservationSearch = "";
let reservationRows = [];
let cancelledRows = [];
let cancelledUnavailable = false;
let cancelTarget = null;
let isCancelling = false;
let isRefreshingReservations = false;
let refreshReservationsAgain = false;

// ─── COURT REMOVAL CONSTANTS ───
const BLOCKING_STATUSES = ["pending", "pending_verification", "confirmed", "queued", "playing"];

document.addEventListener("DOMContentLoaded", async () => {
    await renderCourts();
    await refreshReservations();
    initCalendar();
    listenToCourtChanges();
    listenToReservationChanges();

    document.getElementById("logoutBtn")?.addEventListener("click", async (e) => {
        e.preventDefault();
        await supabase.auth.signOut();
        window.location.href = "../../pages/auth/login.html";
    });

    document.querySelectorAll("input[name='closeReason']").forEach(radio => {
        radio.addEventListener("change", () => {
            const otherInput = document.getElementById("otherReasonInput");
            const selected = document.querySelector("input[name='closeReason']:checked");
            otherInput.style.display = selected?.value === "Others" ? "block" : "none";
            if (selected?.value === "Others") otherInput.focus();
        });
    });

    document.getElementById("cancelResCategory")?.addEventListener("change", updateCancelOutcome);

    document.getElementById("courtSearch")?.addEventListener("input", async (e) => {
        currentFilter = e.target.value;
        await renderCourts(currentFilter);
    });

    setInterval(async () => {
        await Promise.all([
            renderCourts(currentFilter),
            refreshReservations()
        ]);
    }, 30000);
});

function showAlert(message, type = "info") {
    document.getElementById("globalToast")?.remove();

    const colors = {
        success: "#16a34a",
        error: "#ef4444",
        warning: "#f59e0b",
        info: "#3b82f6"
    };

    const toast = document.createElement("div");
    toast.id = "globalToast";
    toast.textContent = message;
    toast.style.cssText = `
        position:fixed;
        top:20px;
        right:20px;
        background:${colors[type] || colors.info};
        color:white;
        padding:12px 16px;
        border-radius:10px;
        box-shadow:0 10px 25px rgba(0,0,0,0.15);
        z-index:99999;
        font-size:14px;
        font-weight:600;
        max-width:320px;
    `;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 5500);
}

function listenToCourtChanges() {
    supabase
        .channel("admin-courts-realtime")
        .on(
            "postgres_changes",
            { event: "*", schema: "public", table: "courts" },
            async () => {
                await renderCourts(currentFilter);
            }
        )
        .subscribe();
}

function listenToReservationChanges() {
    supabase
        .channel("admin-reservations-realtime")
        .on(
            "postgres_changes",
            { event: "*", schema: "public", table: "reservations" },
            async () => {
                await Promise.all([
                    renderCourts(currentFilter),
                    refreshReservations()
                ]);
            }
        )
        .subscribe();
}

function openReasonModal(courtId) {
    pendingDowntimeCourtId = courtId;

    document.querySelectorAll("input[name='closeReason']").forEach(r => r.checked = false);

    const otherInput = document.getElementById("otherReasonInput");
    otherInput.value = "";
    otherInput.style.display = "none";

    const modal = document.getElementById("reasonModal");
    modal.style.display = "flex";
    setTimeout(() => modal.classList.add("show"), 10);
}

function closeReasonModal() {
    const modal = document.getElementById("reasonModal");
    modal.classList.remove("show");
    setTimeout(() => {
        modal.style.display = "none";
    }, 300);
    pendingDowntimeCourtId = null;
}

async function confirmDowntimeReason() {
    const selected = document.querySelector("input[name='closeReason']:checked");

    if (!selected) {
        showAlert("Please select a reason.", "warning");
        return;
    }

    let reason = selected.value;

    if (reason === "Others") {
        const custom = document.getElementById("otherReasonInput").value.trim();

        if (!custom) {
            showAlert("Please specify a reason.", "warning");
            return;
        }

        reason = custom;
    }

    const { error } = await supabase
        .from("courts")
        .update({
            is_active: false,
            closed_reason: reason
        })
        .eq("id", pendingDowntimeCourtId);

    if (error) {
        showAlert("Failed to set downtime: " + error.message, "error");
        return;
    }

    await saveLog(
        "COURT",
        `Court ${pendingDowntimeCourtId} set as ${reason}.`,
        "Business Admin",
        "warning"
    );

    showAlert(`Court set as ${reason}.`, "warning");
    closeReasonModal();
    await renderCourts(currentFilter);
}

function parseTimeToMinutes(timeStr) {
    if (!timeStr) return null;

    const value = timeStr.trim().toUpperCase();
    const match = value.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/);

    if (!match) return null;

    let hours = parseInt(match[1], 10);
    const minutes = parseInt(match[2], 10);
    const period = match[3];

    if (period === "AM" && hours === 12) hours = 0;
    if (period === "PM" && hours !== 12) hours += 12;

    return hours * 60 + minutes;
}

function getCountdownLabel(startTime) {
    const now = new Date();
    const currentMinutes = now.getHours() * 60 + now.getMinutes();
    const startMinutes = parseTimeToMinutes(startTime);

    if (startMinutes === null) return { text: "Time unavailable", type: "unknown" };

    const diff = startMinutes - currentMinutes;

    if (diff > 30) return { text: `Starts in ${diff} min`, type: "normal" };
    if (diff > 0) return { text: `Starting in ${diff} min`, type: "soon" };
    if (diff === 0) return { text: "Start now", type: "now" };

    return { text: `Late by ${Math.abs(diff)} min`, type: "late" };
}

function getClosureMeta(reason) {
    const known = {
        "Maintenance":   { label: "Under Maintenance", icon: "bx-wrench",         cls: "maintenance" },
        "Private Event": { label: "Private Event",     icon: "bx-calendar-star",  cls: "event" },
        "Tournament":    { label: "Tournament",        icon: "bx-trophy",         cls: "tournament" },
    };
    return known[reason] || { label: reason || "Unavailable", icon: "bx-block", cls: "other" };
}

async function renderCourts(filter = "") {
    const courtGrid = document.getElementById("courtGrid");
    if (!courtGrid) return;

    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" });
    const { data: courts, error: courtError } = await supabase
        .from("courts")
        .select("id, name, is_active, closed_reason")
        .is("archived_at", null)
        .order("id");

    if (courtError || !courts) {
        courtGrid.innerHTML = `<p style="color:#ef4444;padding:20px;">Failed to load courts.</p>`;
        return;
    }

    const { data: reservations, error: reservationError } = await supabase
        .from("reservations")
        .select(`
            id,
            court_id,
            start_time,
            end_time,
            status,
            payment_method,
            profiles(full_name, username)
        `)
        .eq("reservation_date", today)
        .eq("status", "playing")
        .order("start_time", { ascending: true });

    if (reservationError) {
        showAlert("Failed to load reservations.", "error");
    }

    const playingMap = {};

    (reservations || []).forEach((r) => {
        if (r.status === "playing" && !playingMap[r.court_id]) {
            playingMap[r.court_id] = r;
        }
    });

    const filtered = courts.filter(court =>
        court.name.toLowerCase().includes(filter.toLowerCase())
    );

    courtGrid.innerHTML = "";

    filtered.forEach((court) => {
        const isMaintenance = !court.is_active;
        const playing = isMaintenance ? null : playingMap[court.id];

        let status;
        let icon;
        let btnText;
        let bodyText;
        let bodySubText;
        let badgeText;

        if (isMaintenance) {
            const meta = getClosureMeta(court.closed_reason);
            status = meta.cls;
            icon = meta.icon;
            btnText = "Restore Court";
            badgeText = meta.label;
            bodyText = meta.label;
            bodySubText = court.closed_reason || "Unavailable";
        } else if (playing) {
            status = "occupied";
            icon = "bx-user";
            btnText = "Change Status";
            badgeText = "occupied";
            bodyText = playing.profiles?.full_name || playing.profiles?.username || "Unknown";
            bodySubText = `${playing.start_time} – ${playing.end_time}`;
        } else {
            status = "vacant";
            icon = "bx-user-check";
            btnText = "Change Status";
            badgeText = "vacant";
            bodyText = "---";
            bodySubText = "Ready for play";
        }

        const reasonBadge = isMaintenance ? `
            <div style="
                display:inline-flex;
                align-items:center;
                gap:4px;
                font-size:10px;
                font-weight:600;
                color:#b91c1c;
                background:#fee2e2;
                border:1px solid #fca5a5;
                padding:3px 8px;
                border-radius: 99px;
                margin-top:4px;
            ">
                <i class='bx bx-info-circle'></i>
                ${court.closed_reason || "Maintenance"}
            </div>
        ` : "";

        const card = document.createElement("div");
        card.className = "court-card";
        if (isMaintenance) card.style.opacity = "0.75";

        card.innerHTML = `
            <div class="c-header">
                <span style="font-weight:700">${court.name}</span>
                <span class="badge badge-${status}">${badgeText}</span>
            </div>

            <div class="c-body ${status}">
                <i class='bx ${icon}'></i>
                <p style="font-weight:600">${bodyText}</p>
                <p style="font-size:11px;color:#999;">${bodySubText}</p>
                ${reasonBadge}
            </div>

            <div class="c-footer">
                <button
                    class="btn-status btn-${status}"
                    onclick="${isMaintenance
                        ? `openConfirm('restore', ${court.id})`
                        : `openConfirm('downtime', ${court.id})`
                    }">
                    ${btnText}
                </button>

                <button class="btn-opt" onclick="toggleOpts(event, ${court.id})">
                    <i class='bx bx-dots-vertical-rounded'></i>
                </button>

                <div class="court-options" id="opts-${court.id}">
                    <button onclick="openEditCourt(${court.id}, '${court.name}')">
                        <i class='bx bx-edit'></i>
                        Edit Court
                    </button>

                    <button onclick="openConfirm('del', ${court.id})" class="delete-option">
                        <i class='bx bx-trash'></i>
                        Remove Court
                    </button>
                </div>
            </div>
        `;

        courtGrid.appendChild(card);
    });

    const addCard = document.createElement("div");
    addCard.className = "court-card add-court-card";
    addCard.onclick = () => openAddCourtModal();
    addCard.innerHTML = `
        <i class='bx bx-plus-circle'></i>
        <p style="font-weight:600">Expansion Court</p>
        <p style="font-size:10px">Add new slot</p>
    `;

    courtGrid.appendChild(addCard);
}

// ─── RESERVATION CONSTANTS ───
const RESERVATION_FIELDS = `
    id,
    court_id,
    user_id,
    reservation_date,
    start_time,
    end_time,
    duration_hours,
    total_amount,
    payment_method,
    payment_type,
    amount_due_now,
    balance_paid,
    status,
    reference_number,
    payment_screenshot,
    coaching_request_id,
    expires_at,
    created_at,
    courts(name),
    profiles(full_name, username)
`;

const CANCELLED_FIELDS = `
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
`;

const CANCEL_CATEGORIES = {
    management: {
        paidNote: "The player will be told they are eligible for a full refund, processed within 5 to 7 business days."
    },
    medical_approved: {
        paidNote: "The player will be told the refund request is approved, processed within 5 to 7 business days."
    },
    player_request: {
        paidNote: "The player will be told this cancellation is not eligible for a refund."
    },
    reschedule_request: {
        paidNote: "The player will be told this is not eligible for a refund and to contact management for courtesy options."
    },
    other: {
        paidNote: "The player will be told this cancellation is not eligible for a refund."
    }
};

const UNPAID_NOTE = "No payment was made, so no refund applies to the player.";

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
    player: "Player",
    system: "System"
};

const RESERVATION_TABS = [
    { key: "active", label: "All active" },
    { key: "pending_verification", label: "Awaiting verification" },
    { key: "pending", label: "Cash pending" },
    { key: "confirmed", label: "Confirmed" },
    { key: "queued", label: "Queued" },
    { key: "cancelled", label: "Cancelled" }
];

const TONE_STYLES = {
    green: "background:#dcfce7;color:#15803d;border:1px solid #86efac;",
    amber: "background:#fef3c7;color:#b45309;border:1px solid #fcd34d;",
    blue: "background:#dbeafe;color:#1d4ed8;border:1px solid #93c5fd;",
    red: "background:#fee2e2;color:#b91c1c;border:1px solid #fca5a5;",
    muted: "background:#f3f4f6;color:#6b7280;border:1px solid #e5e7eb;"
};

// ─── RESERVATION HELPERS ───
function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function roundMoney(value) {
    return Math.round(value * 100) / 100;
}

function formatPeso(value) {
    return `₱${Number(value).toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    })}`;
}

function getManilaToday() {
    return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" });
}

function formatDayLabel(dateStr) {
    const today = getManilaToday();
    if (dateStr === today) return "Today";

    const next = new Date(`${today}T12:00:00`);
    next.setDate(next.getDate() + 1);

    if (dateStr === next.toLocaleDateString("en-CA")) return "Tomorrow";

    const date = new Date(`${dateStr}T00:00:00`);
    if (Number.isNaN(date.getTime())) return String(dateStr);

    return date.toLocaleDateString("en-US", {
        weekday: "short",
        month: "short",
        day: "numeric"
    });
}

function getPlayerName(r) {
    return r.profiles?.full_name || r.profiles?.username || "Unknown";
}

function getCourtName(r) {
    return r.courts?.name || `Court ${r.court_id}`;
}

function pill(text, tone = "muted") {
    return `<span style="font-size:11px;font-weight:600;padding:3px 10px;border-radius:999px;white-space:nowrap;${TONE_STYLES[tone] || TONE_STYLES.muted}">${escapeHtml(text)}</span>`;
}

function isPaidReservation(r) {
    return r.status === "pending_verification" || r.status === "confirmed";
}

function getBalance(r) {
    return roundMoney(Number(r.total_amount || 0) - Number(r.amount_due_now || 0));
}

function getPaidAmount(r) {
    const total = Number(r.total_amount) || 0;

    if (!isPaidReservation(r)) return 0;

    if (r.payment_method === "E-wallet") {
        if (r.payment_type === "dp") {
            const dp = r.amount_due_now != null
                ? Number(r.amount_due_now)
                : roundMoney(total * 0.5);
            return r.balance_paid ? total : dp;
        }
        return total;
    }

    return r.status === "confirmed" ? total : 0;
}

function getPaymentInfo(r) {
    const isEwallet = r.payment_method === "E-wallet";
    const isDP = isEwallet && r.payment_type === "dp";

    if (r.status === "queued") return { label: "Queued · no payment yet", tone: "muted" };

    if (r.status === "pending" && r.expires_at) {
        return { label: "Promoted · waiting for payment", tone: "blue" };
    }

    if (!isEwallet) {
        return r.status === "confirmed"
            ? { label: "Cash · received", tone: "green" }
            : { label: "Cash · unpaid", tone: "amber" };
    }

    if (r.status === "pending_verification") {
        return {
            label: isDP ? "E-wallet DP · awaiting verification" : "E-wallet · awaiting verification",
            tone: "amber"
        };
    }

    if (r.status === "confirmed") {
        if (isDP) {
            return r.balance_paid
                ? { label: "Paid in full", tone: "green" }
                : { label: `DP paid · balance ${formatPeso(getBalance(r))} due`, tone: "amber" };
        }
        return { label: "E-wallet · paid", tone: "green" };
    }

    return { label: r.payment_method || "—", tone: "muted" };
}

function compareReservations(a, b) {
    if (a.reservation_date !== b.reservation_date) {
        return a.reservation_date < b.reservation_date ? -1 : 1;
    }

    const aStart = parseTimeToMinutes(a.start_time) ?? 9999;
    const bStart = parseTimeToMinutes(b.start_time) ?? 9999;

    if (aStart !== bStart) return aStart - bStart;

    return new Date(a.created_at) - new Date(b.created_at);
}

function resolveScreenshotUrl(value) {
    if (!value) return null;

    let url = value;

    if (!/^https?:\/\//i.test(value)) {
        const { data } = supabase.storage.from("payment_screenshot").getPublicUrl(value);
        url = data?.publicUrl || null;
    }

    return url && /^https?:\/\//i.test(url) ? url : null;
}

// ─── RESERVATIONS PANEL ───
function ensureReservationsPanel() {
    let section = document.getElementById("reservationsSection");
    if (section) return section;

    const courtArea = document.querySelector(".court-area");
    if (!courtArea) return null;

    section = document.createElement("div");
    section.id = "reservationsSection";
    section.style.cssText = `
        background:#fff;
        border:1px solid #e5e7eb;
        border-radius:12px;
        padding:16px 18px;
    `;

    section.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding-bottom:10px;border-bottom:1px solid #f0f0f0;margin-bottom:12px;">
            <span style="font-size:13px;font-weight:600;color:#6b7280;text-transform:uppercase;letter-spacing:.04em;">
                Reservations
            </span>
            <input type="text" id="reservationSearch" placeholder="Search player, court or reference..."
                autocomplete="off"
                style="flex:1;min-width:200px;max-width:320px;padding:8px 12px;border:1px solid #e5e7eb;border-radius:8px;font-size:13px;font-family:inherit;">
        </div>
        <div id="reservationTabs" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px;"></div>
        <div id="reservationList" style="display:flex;flex-direction:column;gap:6px;"></div>
    `;

    courtArea.appendChild(section);

    section.querySelector("#reservationSearch").addEventListener("input", (e) => {
        reservationSearch = e.target.value;
        renderReservationList();
    });

    section.querySelector("#reservationTabs").addEventListener("click", (e) => {
        const btn = e.target.closest("[data-tab]");
        if (!btn) return;

        reservationFilter = btn.dataset.tab;
        renderReservationList();
    });

    section.querySelector("#reservationList").addEventListener("click", (e) => {
        const btn = e.target.closest("[data-action]");
        if (!btn) return;

        handleReservationAction(btn.dataset.action, btn.dataset.id);
    });

    return section;
}

async function refreshReservations() {
    if (isRefreshingReservations) {
        refreshReservationsAgain = true;
        return;
    }

    isRefreshingReservations = true;

    try {
        do {
            refreshReservationsAgain = false;
            await loadReservations();
        } while (refreshReservationsAgain);
    } finally {
        isRefreshingReservations = false;
    }
}

async function loadReservations() {
    if (!ensureReservationsPanel()) return;

    const today = getManilaToday();
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

    const [activeResult, cancelledResult] = await Promise.all([
        supabase
            .from("reservations")
            .select(RESERVATION_FIELDS)
            .gte("reservation_date", today)
            .in("status", ["pending", "pending_verification", "confirmed", "queued"])
            .order("reservation_date", { ascending: true })
            .limit(300),
        supabase
            .from("reservations")
            .select(CANCELLED_FIELDS)
            .eq("status", "cancelled")
            .not("cancellation_reason", "is", null)
            .gte("cancelled_at", weekAgo)
            .order("cancelled_at", { ascending: false })
            .limit(50)
    ]);

    if (activeResult.error) {
        const listEl = document.getElementById("reservationList");
        if (listEl) {
            listEl.innerHTML = `<p style="color:#ef4444;font-size:13px;padding:12px 0;text-align:center;">Failed to load reservations.</p>`;
        }
        return;
    }

    reservationRows = (activeResult.data || []).slice().sort(compareReservations);
    cancelledUnavailable = !!cancelledResult.error;
    cancelledRows = cancelledResult.error ? [] : (cancelledResult.data || []);

    renderReservationList();
}

function matchesReservationFilter(r) {
    if (reservationFilter === "active") {
        return ["pending", "pending_verification", "confirmed"].includes(r.status);
    }
    return r.status === reservationFilter;
}

function matchesReservationSearch(r, term) {
    if (!term) return true;

    const haystack = [
        getPlayerName(r),
        getCourtName(r),
        r.reference_number || "",
        r.cancellation_reason || "",
        CATEGORY_LABELS[r.cancellation_category] || ""
    ].join(" ").toLowerCase();

    return haystack.includes(term);
}

function getManilaNowMinutes() {
    const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: "Asia/Manila",
        hour: "numeric",
        minute: "numeric",
        hour12: false
    }).formatToParts(new Date());

    const hour = Number(parts.find(p => p.type === "hour")?.value) % 24;
    const minute = Number(parts.find(p => p.type === "minute")?.value);

    return hour * 60 + minute;
}

function needsVerification(r, today) {
    if (r.status !== "pending_verification" || r.reservation_date !== today) return false;

    const start = parseTimeToMinutes(r.start_time);
    return start !== null && start - getManilaNowMinutes() <= 60;
}

function getRowActions(r) {
    const actions = [];

    if (r.status === "pending_verification") {
        actions.push({ key: "verify", label: "Verify", tone: "green" });
    }

    if (r.status === "pending" && r.payment_method === "Cash" && !r.expires_at) {
        actions.push({ key: "cash", label: "Confirm cash", tone: "green" });
    }

    if (r.status === "confirmed" && r.payment_type === "dp" && !r.balance_paid) {
        actions.push({ key: "balance", label: "Collect balance", tone: "green" });
    }

    actions.push({ key: "cancel", label: "Cancel", tone: "red" });

    return actions;
}

function buildActionButton(action, id) {
    const style = action.tone === "green"
        ? "border:1px solid #86efac;background:#f0fdf4;color:#15803d;"
        : "border:1px solid #fca5a5;background:#fef2f2;color:#b91c1c;";

    return `
        <button data-action="${action.key}" data-id="${escapeHtml(id)}"
            style="font-size:12px;font-weight:600;padding:6px 14px;border-radius:8px;cursor:pointer;font-family:inherit;white-space:nowrap;${style}">
            ${escapeHtml(action.label)}
        </button>
    `;
}

function buildReservationRow(r, today) {
    const payment = getPaymentInfo(r);
    const countdown = r.status === "confirmed" && r.reservation_date === today
        ? getCountdownLabel(r.start_time)
        : null;

    const countdownTone = countdown
        ? (countdown.type === "late" ? "red"
            : countdown.type === "soon" ? "amber"
            : countdown.type === "now" ? "blue"
            : "muted")
        : "muted";

    const urgent = needsVerification(r, today);
    const lateStyle = countdown?.type === "late" || urgent ? "border-left:3px solid #ef4444;" : "";

    return `
        <div style="align-items:center;padding:10px 12px;border-radius:8px;background:#fafafa;border:1px solid #f0f0f0;${lateStyle}">
            <div>
                <div style="font-size:11px;color:#9ca3af;font-weight:500;">
                    ${escapeHtml(getCourtName(r))} · ${escapeHtml(formatDayLabel(r.reservation_date))}
                </div>
                <div style="font-size:12px;color:#111827;font-weight:600;">
                    ${escapeHtml(r.start_time)} – ${escapeHtml(r.end_time)}
                </div>
            </div>

            <div>
                <div style="font-size:13px;font-weight:600;color:#111827;">
                    ${escapeHtml(getPlayerName(r))}
                </div>
                <div style="margin-top:4px;margin-bottom:4px;display:flex;gap:6px;flex-wrap:wrap;">
                    ${pill(payment.label, payment.tone)}
                    ${urgent ? pill("Needs verification", "red") : ""}
                    ${r.coaching_request_id ? pill("Coaching session", "blue") : ""}
                    ${countdown ? pill(countdown.text, countdownTone) : ""}
                </div>
            </div>

            <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;">
                ${getRowActions(r).map(action => buildActionButton(action, r.id)).join("")}
            </div>
        </div>
    `;
}

function buildCancelledRow(r) {
    const category = CATEGORY_LABELS[r.cancellation_category] || r.cancellation_category || "—";
    const role = ROLE_LABELS[r.cancelled_by_role] || "—";
    const when = r.cancelled_at
        ? new Date(r.cancelled_at).toLocaleString("en-PH", {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone: "Asia/Manila"
        })
        : "—";

    return `
        <div style="align-items:start;padding:10px 12px;border-radius:8px;background:#fafafa;border:1px solid #f0f0f0;">
            <div>
                <div style="font-size:11px;color:#9ca3af;font-weight:500;">
                    ${escapeHtml(getCourtName(r))} · ${escapeHtml(formatDayLabel(r.reservation_date))}
                </div>
                <div style="font-size:12px;color:#111827;font-weight:600;">
                    ${escapeHtml(r.start_time)} – ${escapeHtml(r.end_time)}
                </div>
            </div>

            <div>
                <div style="font-size:13px;font-weight:600;color:#111827;">
                    ${escapeHtml(getPlayerName(r))}
                </div>
                <div style="margin-top:4px;">${pill(category, "muted")}</div>
                <div style="font-size:12px;color:#4b5563;margin-top:6px;line-height:1.5;word-break:break-word;">
                    ${escapeHtml(r.cancellation_reason || "")}
                </div>
            </div>

            <div style="text-align:right;font-size:11px;color:#6b7280;line-height:1.5;">
                <div style="font-weight:600;">${escapeHtml(role)}</div>
                <div>${escapeHtml(when)}</div>
            </div>
        </div>
    `;
}

function renderReservationList() {
    const tabsEl = document.getElementById("reservationTabs");
    const listEl = document.getElementById("reservationList");
    if (!tabsEl || !listEl) return;

    const term = reservationSearch.trim().toLowerCase();
    const today = getManilaToday();

    const counts = {
        active: reservationRows.filter(r => ["pending", "pending_verification", "confirmed"].includes(r.status)).length,
        pending_verification: reservationRows.filter(r => r.status === "pending_verification").length,
        pending: reservationRows.filter(r => r.status === "pending").length,
        confirmed: reservationRows.filter(r => r.status === "confirmed").length,
        queued: reservationRows.filter(r => r.status === "queued").length,
        cancelled: cancelledRows.length
    };

    tabsEl.innerHTML = RESERVATION_TABS.map(tab => {
        const isActive = tab.key === reservationFilter;

        return `
            <button data-tab="${tab.key}"
                style="font-size:12px;font-weight:600;padding:6px 12px;border-radius:999px;cursor:pointer;font-family:inherit;border:1px solid ${isActive ? "#16a34a" : "#e5e7eb"};background:${isActive ? "#16a34a" : "#fff"};color:${isActive ? "#fff" : "#4b5563"};">
                ${escapeHtml(tab.label)} (${counts[tab.key]})
            </button>
        `;
    }).join("");

    if (reservationFilter === "cancelled") {
        if (cancelledUnavailable) {
            listEl.innerHTML = `<p style="font-size:13px;color:#9ca3af;text-align:center;padding:12px 0;">Cancellation history is not available yet.</p>`;
            return;
        }

        const rows = cancelledRows.filter(r => matchesReservationSearch(r, term));

        listEl.innerHTML = rows.length
            ? rows.map(buildCancelledRow).join("")
            : `<p style="font-size:13px;color:#9ca3af;text-align:center;padding:12px 0;">No cancelled reservations recorded yet.</p>`;
        return;
    }

    const rows = reservationRows
        .filter(matchesReservationFilter)
        .filter(r => matchesReservationSearch(r, term));

    listEl.innerHTML = rows.length
        ? rows.map(r => buildReservationRow(r, today)).join("")
        : `<p style="font-size:13px;color:#9ca3af;text-align:center;padding:12px 0;">No reservations in this view.</p>`;
}

// ─── CANCEL RESERVATION ───
function openCancelReservation(id) {
    const r = reservationRows.find(row => row.id === id);
    if (!r) return;

    cancelTarget = r;

    const payment = getPaymentInfo(r);
    const paid = isPaidReservation(r);
    const screenshotUrl = resolveScreenshotUrl(r.payment_screenshot);

    const detail = (label, value) => `
        <div style="display:flex;justify-content:space-between;gap:12px;padding:6px 0;border-bottom:1px dashed #e5e7eb;font-size:13px;">
            <span style="color:#6b7280;">${escapeHtml(label)}</span>
            <span style="font-weight:600;color:#111827;text-align:right;word-break:break-word;">${value}</span>
        </div>
    `;

    const notice = paid
        ? `<div style="margin-top:10px;padding:10px 12px;border-radius:8px;background:#fffbeb;border:1px solid #fcd34d;color:#b45309;font-size:12px;line-height:1.5;">This reservation is paid. Please check the original payment before deciding on the refund, which is handled outside the system.</div>`
        : `<div style="margin-top:10px;padding:10px 12px;border-radius:8px;background:#f3f4f6;border:1px solid #e5e7eb;color:#4b5563;font-size:12px;line-height:1.5;">Nothing has been paid for this reservation.</div>`;

    document.getElementById("cancelResDetails").innerHTML = `
        ${detail("Player", escapeHtml(getPlayerName(r)))}
        ${detail("Court", escapeHtml(getCourtName(r)))}
        ${detail("Date", escapeHtml(`${formatDayLabel(r.reservation_date)} (${r.reservation_date})`))}
        ${detail("Time", escapeHtml(`${r.start_time} – ${r.end_time}`))}
        ${detail("Payment", escapeHtml(payment.label))}
        ${detail("Paid so far", escapeHtml(formatPeso(getPaidAmount(r))))}
        ${r.reference_number ? detail("Reference no.", escapeHtml(r.reference_number)) : ""}
        ${screenshotUrl ? detail("Proof of payment", `<a href="${escapeHtml(screenshotUrl)}" target="_blank" rel="noopener" style="color:#2563eb;">View screenshot</a>`) : ""}
        ${r.coaching_request_id ? detail("Type", "Coaching session") : ""}
        ${notice}
    `;

    document.getElementById("cancelResCategory").value = "";
    document.getElementById("cancelResReason").value = "";
    updateCancelOutcome();

    document.getElementById("cancelResModal").classList.add("show");
}

function closeCancelReservationModal() {
    document.getElementById("cancelResModal")?.classList.remove("show");
    cancelTarget = null;
}

function toggleCancelReasonField(category) {
    const reasonEl = document.getElementById("cancelResReason");
    if (!reasonEl) return;

    const show = category === "other";
    reasonEl.style.display = show ? "" : "none";

    const label = document.querySelector('label[for="cancelResReason"]');
    if (label) label.style.display = show ? "" : "none";

    if (!show) reasonEl.value = "";
}

function updateCancelOutcome() {
    const outcomeEl = document.getElementById("cancelResOutcome");
    const category = document.getElementById("cancelResCategory")?.value;

    toggleCancelReasonField(category);

    if (!outcomeEl) return;

    if (!category || !CANCEL_CATEGORIES[category]) {
        outcomeEl.textContent = "Choose a category. It decides what the player is told about refunds.";
        return;
    }

    outcomeEl.textContent = cancelTarget && isPaidReservation(cancelTarget)
        ? CANCEL_CATEGORIES[category].paidNote
        : UNPAID_NOTE;
}

async function confirmCancelReservation() {
    if (!cancelTarget || isCancelling) return;

    const category = document.getElementById("cancelResCategory").value;
    const typedReason = document.getElementById("cancelResReason").value.trim();

    if (!category) {
        showAlert("Please select a cancellation category.", "warning");
        return;
    }

    if (category === "other" && typedReason.length < 3) {
        showAlert("Please enter the reason for cancelling.", "warning");
        return;
    }

    const reason = category === "other"
        ? typedReason
        : (CATEGORY_LABELS[category] || category);

    const target = cancelTarget;
    const confirmBtn = document.getElementById("cancelResConfirmBtn");

    isCancelling = true;
    if (confirmBtn) confirmBtn.disabled = true;

    try {
        const { data: result, error } = await supabase.rpc("admin_cancel_reservation", {
            p_reservation_id: target.id,
            p_category: category,
            p_reason: reason
        });

        if (error) {
            showAlert("Failed to cancel: " + error.message, "error");
            return;
        }

        if (result !== "success") {
            const messages = {
                not_allowed: "Only the Business Admin can cancel reservations.",
                invalid_category: "Please select a valid cancellation category.",
                reason_required: "Please enter the reason for cancelling.",
                not_found: "This reservation no longer exists.",
                not_cancellable: "This reservation can no longer be cancelled. Its status has changed."
            };

            showAlert(messages[result] || `Unable to cancel: ${result}`, "error");

            if (result === "not_found" || result === "not_cancellable") {
                closeCancelReservationModal();
                await refreshReservations();
            }
            return;
        }

        await saveLog(
            "SYSTEM",
            `Reservation cancelled: ${getCourtName(target)} on ${target.reservation_date} (${target.start_time}–${target.end_time}). ${CATEGORY_LABELS[category]}: ${reason}`,
            "Business Admin",
            "warning"
        );

        showAlert("Reservation cancelled. The player has been notified.", "success");
        closeCancelReservationModal();

        await Promise.all([
            refreshReservations(),
            renderCourts(currentFilter)
        ]);
    } finally {
        isCancelling = false;
        if (confirmBtn) confirmBtn.disabled = false;
    }
}

// ─── RESERVATION ACTIONS ───
const CONFIRM_MESSAGES = {
    not_allowed: "Only the Business Admin can do this.",
    not_found: "This reservation no longer exists.",
    not_verifiable: "This reservation is no longer waiting for verification.",
    not_confirmable: "This reservation can no longer be confirmed as a cash payment.",
    awaiting_selection: "The player has not selected a payment method yet.",
    coach_linked: "This is a coaching reservation. Please refresh and try again."
};

const BALANCE_MESSAGES = {
    not_allowed: "Only the Business Admin can do this.",
    not_found: "This reservation no longer exists.",
    not_dp: "This reservation has no down payment.",
    not_confirmed: "Verify the down payment first before collecting the balance."
};

function detailRowHtml(label, valueHtml) {
    return `
        <div style="display:flex;justify-content:space-between;gap:12px;padding:6px 0;border-bottom:1px dashed #e5e7eb;font-size:13px;">
            <span style="color:#6b7280;">${escapeHtml(label)}</span>
            <span style="font-weight:600;color:#111827;text-align:right;word-break:break-word;">${valueHtml}</span>
        </div>
    `;
}

function getReservationBasics(r) {
    return `
        ${detailRowHtml("Player", escapeHtml(getPlayerName(r)))}
        ${detailRowHtml("Court", escapeHtml(getCourtName(r)))}
        ${detailRowHtml("When", escapeHtml(`${formatDayLabel(r.reservation_date)} · ${r.start_time} – ${r.end_time}`))}
    `;
}

function showActionDialog({ title, bodyHtml, confirmText, onConfirm }) {
    document.getElementById("_actionDialog")?.remove();

    const overlay = document.createElement("div");
    overlay.id = "_actionDialog";
    overlay.style.cssText = `
        display:flex;
        position:fixed;
        inset:0;
        z-index:99999;
        background:rgba(15,23,42,0.55);
        align-items:center;
        justify-content:center;
    `;

    overlay.innerHTML = `
        <div style="background:#fff;border-radius:16px;padding:24px;width:90%;max-width:420px;max-height:90vh;overflow-y:auto;box-shadow:0 20px 60px rgba(0,0,0,0.15);">
            <h3 style="margin:0 0 10px;font-size:16px;font-weight:800;color:#111827;">${escapeHtml(title)}</h3>
            <div style="font-size:13px;color:#4b5563;line-height:1.55;">${bodyHtml}</div>
            <div style="display:flex;gap:10px;margin-top:18px;">
                <button id="_actionYes" style="flex:1;padding:11px;background:#16a34a;color:#fff;border:none;border-radius:10px;font-size:14px;font-weight:700;cursor:pointer;font-family:inherit;">${escapeHtml(confirmText)}</button>
                <button id="_actionNo" style="flex:1;padding:11px;background:#f1f5f9;color:#374151;border:none;border-radius:10px;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit;">Cancel</button>
            </div>
        </div>
    `;

    document.body.appendChild(overlay);

    const yesBtn = overlay.querySelector("#_actionYes");
    const close = () => overlay.remove();

    yesBtn.addEventListener("click", async () => {
        yesBtn.disabled = true;

        try {
            await onConfirm();
        } finally {
            close();
        }
    });

    overlay.querySelector("#_actionNo").addEventListener("click", close);
    overlay.addEventListener("click", (e) => {
        if (e.target === overlay) close();
    });
}

function handleReservationAction(action, id) {
    const r = reservationRows.find(row => row.id === id);
    if (!r) return;

    if (action === "cancel") {
        openCancelReservation(id);
        return;
    }

    if (action === "verify") {
        openVerifyDialog(r);
        return;
    }

    if (action === "cash") {
        openCashDialog(r);
        return;
    }

    if (action === "balance") {
        openBalanceDialog(r);
    }
}

function getAmountToVerify(r) {
    const total = Number(r.total_amount) || 0;

    if (r.payment_type !== "dp") return total;

    return r.amount_due_now != null
        ? Number(r.amount_due_now)
        : roundMoney(total * 0.5);
}

function openVerifyDialog(r) {
    const isDP = r.payment_type === "dp";
    const screenshotUrl = resolveScreenshotUrl(r.payment_screenshot);

    showActionDialog({
        title: "Verify Payment",
        confirmText: "Verify Payment",
        bodyHtml: `
            ${getReservationBasics(r)}
            ${detailRowHtml(
                isDP ? "Down payment to verify (50%)" : "Amount to verify",
                `<span style="color:#15803d;">${escapeHtml(formatPeso(getAmountToVerify(r)))}</span>`
            )}
            ${isDP ? detailRowHtml("Balance at the counter", escapeHtml(formatPeso(getBalance(r)))) : ""}
            ${r.reference_number ? detailRowHtml("Reference no.", escapeHtml(r.reference_number)) : ""}
            ${screenshotUrl ? detailRowHtml("Proof of payment", `<a href="${escapeHtml(screenshotUrl)}" target="_blank" rel="noopener" style="color:#2563eb;">View screenshot</a>`) : ""}
            <p style="margin:12px 0 0;font-size:12px;color:#6b7280;">
                Compare the amount and reference number with your GCash or Maya transaction history before verifying.
            </p>
        `,
        onConfirm: () => runConfirmation(r, "admin_verify_reservation", "Payment verified. Reservation confirmed.")
    });
}

function openCashDialog(r) {
    showActionDialog({
        title: "Confirm Cash Payment",
        confirmText: "Cash Received",
        bodyHtml: `
            ${getReservationBasics(r)}
            ${detailRowHtml("Cash to receive", `<span style="color:#15803d;">${escapeHtml(formatPeso(r.total_amount))}</span>`)}
            <p style="margin:12px 0 0;font-size:12px;color:#6b7280;">
                Confirm only after the player has paid the full amount in cash at the counter.
            </p>
        `,
        onConfirm: () => runConfirmation(r, "admin_confirm_cash", "Cash received. Reservation confirmed.")
    });
}

function openBalanceDialog(r) {
    showActionDialog({
        title: "Collect Balance",
        confirmText: "Balance Received",
        bodyHtml: `
            ${getReservationBasics(r)}
            ${detailRowHtml("Balance to collect", `<span style="color:#15803d;">${escapeHtml(formatPeso(getBalance(r)))}</span>`)}
            <p style="margin:12px 0 0;font-size:12px;color:#6b7280;">
                Confirm only after the remaining balance has been received in cash at the counter.
            </p>
        `,
        onConfirm: () => runBalanceCollection(r)
    });
}

async function runConfirmation(r, rpcName, successMessage) {
    let result;

    if (r.coaching_request_id) {
        const { data: { user } } = await supabase.auth.getUser();

        const { data, error } = await supabase.rpc("verify_reservation_payment", {
            p_reservation_id: r.id,
            p_employee_id: user?.id
        });

        if (error) {
            showAlert("Failed: " + error.message, "error");
            return;
        }

        if (data === "slot_already_taken") {
            showAlert("Payment noted, but this coach slot was already taken by another player. The reservation was declined.", "warning");
            await refreshReservations();
            return;
        }

        result = data;
    } else {
        const { data, error } = await supabase.rpc(rpcName, { p_reservation_id: r.id });

        if (error) {
            showAlert("Failed: " + error.message, "error");
            return;
        }

        result = data;
    }

    if (result === "success") {
        showAlert(
            r.coaching_request_id ? "Payment verified. Sent to the coach for confirmation." : successMessage,
            "success"
        );
        await refreshReservations();
        return;
    }

    if (result === "already_confirmed") {
        showAlert("This reservation was already confirmed.", "info");
        await refreshReservations();
        return;
    }

    showAlert(CONFIRM_MESSAGES[result] || `Unable to confirm: ${result}`, "error");

    if (result === "not_found" || result === "not_verifiable" || result === "not_confirmable") {
        await refreshReservations();
    }
}

async function runBalanceCollection(r) {
    const { data: result, error } = await supabase.rpc("admin_collect_balance", {
        p_reservation_id: r.id
    });

    if (error) {
        showAlert("Failed: " + error.message, "error");
        return;
    }

    if (result === "success") {
        showAlert("Balance received. The reservation is paid in full.", "success");
        await refreshReservations();
        return;
    }

    if (result === "already_paid") {
        showAlert("This balance was already marked as paid.", "info");
        await refreshReservations();
        return;
    }

    showAlert(BALANCE_MESSAGES[result] || `Unable to update: ${result}`, "error");
}

// ─── COURT REMOVAL ───
async function countUpcomingReservations(courtId) {
    const { count, error } = await supabase
        .from("reservations")
        .select("id", { count: "exact", head: true })
        .eq("court_id", courtId)
        .gte("reservation_date", getManilaToday())
        .in("status", BLOCKING_STATUSES);

    return { count: count || 0, error };
}

async function archiveCourt(courtId) {
    const { count, error: countError } = await countUpcomingReservations(courtId);

    if (countError) {
        showAlert("Could not check reservations: " + countError.message, "error");
        return false;
    }

    if (count > 0) {
        showAlert(
            `Cannot remove this court. It has ${count} upcoming reservation(s). Cancel or finish them first.`,
            "warning"
        );
        return false;
    }

    const { error } = await supabase
        .from("courts")
        .update({ archived_at: new Date().toISOString() })
        .eq("id", courtId);

    if (error) {
        showAlert("Failed to remove court: " + error.message, "error");
        return false;
    }

    await saveLog(
        "COURT",
        `Court ${courtId} removed (archived). Reservation history kept.`,
        "Business Admin",
        "warning"
    );

    showAlert("Court removed. Its reservation history is kept.", "success");
    return true;
}

function openConfirm(type, id = null) {
    if (type === "downtime") {
        openReasonModal(id);
        return;
    }

    activeAction = { type, id };

    const modal = document.getElementById("confirmModal");
    const title = document.getElementById("modalTitle");
    const text = document.getElementById("modalText");

    const messages = {
        restore: {
            t: "Restore Court",
            b: "Set this court back to active?"
        },
        add: {
            t: "New Court",
            b: "Add a new court to the system?"
        },
        del: {
            t: "Remove Court",
            b: "Remove this court? It will be hidden from the system, but its reservation history is kept. Courts with upcoming reservations cannot be removed."
        }
    };

    const m = messages[type] || { t: "Confirm", b: "Proceed?" };

    title.innerText = m.t;
    text.innerText = m.b;

    modal.style.display = "flex";
    setTimeout(() => modal.classList.add("show"), 10);
}

function closeConfirm() {
    const modal = document.getElementById("confirmModal");
    modal.classList.remove("show");
    setTimeout(() => {
        modal.style.display = "none";
    }, 300);
}

document.getElementById("modalConfirmBtn")?.addEventListener("click", async () => {
    if (!activeAction) return;

    const { type, id } = activeAction;
    if (type === "restore") {
        const { data: { user }, error: authError } =
            await supabase.auth.getUser();

        if (authError || !user) {
            showAlert("User not authenticated.", "error");
            return;
        }

        const { error } = await supabase
            .from("courts")
            .update({
                is_active: true,
                closed_reason: null
            })
            .eq("id", id);

        if (error) {
            showAlert("Failed to restore court: " + error.message, "error");
            return;
        }

        await saveLog(
            "COURT",
            `Court ${id} restored and made available.`,
            "Business Admin",
            "success"
        );

        const { error: issueError } = await supabase
            .from("court_issues")
            .update({
                status: "resolved",
                resolved_by: user.id,
                resolved_at: new Date().toISOString()
            })
            .eq("court_id", id)
            .eq("status", "approved");

        if (issueError) {
            showAlert(
                "Court restored but issue failed to resolve: " +
                issueError.message,
                "error"
            );
            return;
        }

        showAlert("Court restored successfully.", "success");
    } else if (type === "del") {
        await archiveCourt(id);
    }

    closeConfirm();
    await renderCourts(currentFilter);
});

function toggleOpts(e, id) {
    e.stopPropagation();

    document.querySelectorAll(".court-options").forEach((el) => {
        el.style.display = "none";
    });

    const target = document.getElementById(`opts-${id}`);
    if (target) target.style.display = "block";
}

window.addEventListener("click", () => {
    document.querySelectorAll(".court-options").forEach((el) => {
        el.style.display = "none";
    });
});

function initCalendar() {
    const grid = document.getElementById("calGrid");
    const label = document.getElementById("calMonth");

    if (!grid || !label) return;

    grid.innerHTML = "";

    const now = new Date();
    label.innerText = now.toLocaleString("default", {
        month: "long",
        year: "numeric"
    });

    const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();

    for (let i = 1; i <= daysInMonth; i++) {
        const day = document.createElement("div");
        day.innerText = i;
        day.className = i === now.getDate() ? "cal-today" : "cal-day";
        grid.appendChild(day);
    }
}

// ─── COURT EDIT AND ADD ───
let editingCourtId = null;

function openEditCourt(id, name) {
    editingCourtId = id;
    document.getElementById("editCourtName").value = name;
    document.getElementById("editCourtModal").classList.add("show");
}

function closeEditCourtModal() {
    document.getElementById("editCourtModal").classList.remove("show");
    editingCourtId = null;
}

async function saveCourtEdit() {
    const name = document.getElementById("editCourtName").value.trim();

    if (!name) {
        showAlert("Enter a valid court name.", "warning");
        return;
    }

    const { error } = await supabase
        .from("courts")
        .update({
            name
        })
        .eq("id", editingCourtId);

    if (error) {
        showAlert("Failed to update court: " + error.message, "error");
        return;
    }

    await saveLog(
        "COURT",
        `Court ${editingCourtId} renamed to "${name}".`,
        "Business Admin",
        "info"
    );

    showAlert("Court updated successfully.", "success");
    closeEditCourtModal();
    await renderCourts(currentFilter);
}

function openAddCourtModal() {
    document.getElementById("addCourtName").value = "";
    document.getElementById("addCourtModal").classList.add("show");
}

function closeAddCourtModal() {
    document.getElementById("addCourtModal").classList.remove("show");
}

async function saveNewCourt() {
    const name = document.getElementById("addCourtName").value.trim();

    if (!name) {
        showAlert("Enter a valid court name.", "warning");
        return;
    }

    const { error } = await supabase
        .from("courts")
        .insert({
            name,
            is_active: true
        });

    if (error) {
        showAlert("Failed to add court: " + error.message, "error");
        return;
    }

    await saveLog(
        "COURT",
        `New court "${name}" added.`,
        "Business Admin",
        "success"
    );

    showAlert("Court added successfully.", "success");
    closeAddCourtModal();
    await renderCourts(currentFilter);
}

// ─── WINDOW EXPORTS ───
window.openConfirm = openConfirm;
window.closeConfirm = closeConfirm;
window.closeReasonModal = closeReasonModal;
window.confirmDowntimeReason = confirmDowntimeReason;
window.toggleOpts = toggleOpts;
window.openEditCourt = openEditCourt;
window.closeEditCourtModal = closeEditCourtModal;
window.saveCourtEdit = saveCourtEdit;
window.openAddCourtModal = openAddCourtModal;
window.closeAddCourtModal = closeAddCourtModal;
window.saveNewCourt = saveNewCourt;
window.closeCancelReservationModal = closeCancelReservationModal;
window.confirmCancelReservation = confirmCancelReservation;