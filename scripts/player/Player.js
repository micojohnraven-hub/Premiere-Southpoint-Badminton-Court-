import { supabase } from "../supabase/supabaseClient.js";
import { checkAndShowAnnouncements, loadUserAnnouncements } from "../../scripts/shared/Announcement.js";
import { saveLog } from "../../scripts/sysAdmin/sysLogs.js";

// ─── CONSTANTS ───

const AVATAR_BUCKET = "avatars";
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const PHONE_PATTERN = /^09\d{9}$/;
const USERNAME_PATTERN = /^[A-Za-z0-9._]{3,30}$/;
const GENDER_LABELS = {
    male: "Male",
    female: "Female"
};
const AVATAR_EXTENSIONS = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp"
};

const LEVEL_CONFIG = {
    Beginner: {
        requirements: [
            { text: "Basic Strokes (Clear, Drop, Serve, Smash)", key: "basic_strokes", type: "Technique" },
            { text: "Basic Footwork (Front, Back, Side Movement)", key: "basic_footwork", type: "Agility" },
            { text: "Proper Gripping (Forehand/Backhand)", key: "proper_gripping", type: "Accuracy" },
            { text: "Basic Rally Construction", key: "rally_construction", type: "Strategy" }
        ]
    },
    Intermediate: {
        requirements: [
            { text: "Consistency in Clear-Drop-Smash sequences", key: "stroke_consistency", type: "Technique" },
            { text: "Net Play Accuracy", key: "net_play_accuracy", type: "Accuracy" },
            { text: "Strategic Shot Selection", key: "shot_selection", type: "Strategy" },
            { text: "Awareness of Positioning", key: "positioning_awareness", type: "Agility" }
        ]
    },
    Advanced: {
        requirements: [
            { text: "Mastery of All Strokes", key: "stroke_mastery", type: "Technique" },
            { text: "Precision and Power", key: "precision_power", type: "Strength" },
            { text: "Efficient Footwork and Speed", key: "footwork_speed", type: "Agility" },
            { text: "Strategies", key: "strategies", type: "Strategy" },
            { text: "Deceptions", key: "deceptions", type: "Strategy" },
            { text: "Recovery Between Rallies", key: "recovery", type: "Agility" }
        ]
    }
};

const SKILL_TIPS = {
    Technique: [
        "Practice your overhead clear daily — focus on full arm extension and wrist snap at contact.",
        "Drill your backhand drop shot repeatedly; use a wall or feeder to build muscle memory.",
        "Work on your smash angle — hit from high contact point and follow through downward."
    ],
    Agility: [
        "Do 6-point footwork drills on the badminton court every session — front corners, mid, and back corners.",
        "Practice chasse steps to the rear court and lunge returns to the net repeatedly.",
        "Improve your split-step reaction: pause at center, split-step when opponent hits, then move."
    ],
    Accuracy: [
        "Place targets (towels or cones) on court and aim your net drops and lifts at them.",
        "Practice cross-court net kills — focus on a flat, tight trajectory just above the tape.",
        "Drill straight and cross-court drops from the rear court — alternate every 10 shots."
    ],
    Strategy: [
        "Study your opponent early — identify if they're weak on backhand or slow at the net.",
        "Practice the lift → clear → drop → net kill pattern to build rally construction habits.",
        "Work on serve variation: low serve, flick serve, and drive serve to keep opponents guessing."
    ],
    Strength: [
        "Do wrist curls and forearm exercises to improve smash power and racket control.",
        "Train explosive lunges — these directly improve your ability to reach wide shots.",
        "Add jump rope to your routine — it builds the calf strength needed for quick court movement."
    ]
};

const getRandomTip = (type) => {
    const tips = SKILL_TIPS[type] || ["Keep practicing consistently!"];
    return tips[Math.floor(Math.random() * tips.length)];
};

const getTargetLevel = (level) =>
    level === "Beginner"
        ? "Intermediate"
        : level === "Intermediate"
        ? "Advanced"
        : "Advanced";

// ─── ACCOUNT STATE ───

const account = {
    user: null,
    profile: null,
    level: null,
    winrate: null,
    pendingFile: null,
    previewUrl: null
};

const byId = (id) => document.getElementById(id);

const getDisplayName = () =>
    account.profile?.full_name ||
    account.user?.user_metadata?.full_name ||
    "No Name";

const getAvatarUrl = () =>
    account.profile?.avatar_url ||
    account.user?.user_metadata?.avatar_url ||
    account.user?.user_metadata?.picture ||
    "";

// ─── PHONE HELPERS ───

function normalizePhone(value) {
    let digits = String(value || "").replace(/\D/g, "");

    if (digits.startsWith("63") && digits.length === 12) {
        digits = "0" + digits.slice(2);
    }

    return digits.slice(0, 11);
}

function formatPhoneInput(value) {
    const raw = String(value || "").trim();
    const digits = raw.replace(/\D/g, "");

    if (raw.startsWith("+")) {
        return "+" + digits.slice(0, 12);
    }

    return digits.slice(0, 11);
}

const getPhone = () =>
    normalizePhone(
        account.profile?.contact_number ||
        account.user?.user_metadata?.contact_number ||
        account.user?.phone ||
        ""
    );

// ─── CLOCK ───

function startClock() {
    const timeEl = byId("clockTime");
    const dateEl = byId("clockDate");

    if (!timeEl || !dateEl) return;

    const tick = () => {
        const now = new Date();

        timeEl.textContent = now.toLocaleTimeString("en-PH", {
            hour: "numeric",
            minute: "2-digit",
            second: "2-digit"
        });

        dateEl.textContent = now.toLocaleDateString("en-PH", {
            weekday: "long",
            month: "long",
            day: "numeric",
            year: "numeric"
        });
    };

    tick();
    setInterval(tick, 1000);
}

// ─── ACCOUNT RENDERING ───

function setAvatar(url) {
    document.querySelectorAll(".avatar-slot").forEach((slot) => {
        const img = slot.querySelector(".js-avatar-img");

        if (!img) return;

        if (url) {
            img.src = url;
            slot.classList.add("has-photo");
        } else {
            img.removeAttribute("src");
            slot.classList.remove("has-photo");
        }
    });
}

function setLevelBadges() {
    document.querySelectorAll(".js-level-badge").forEach((badge) => {
        badge.textContent = account.level || "Not Assessed";

        if (account.level) {
            badge.dataset.level = account.level;
        } else {
            delete badge.dataset.level;
        }
    });
}

function renderAccount() {
    const name = getDisplayName();
    const email = account.user?.email || "";

    byId("chipName").textContent = name;
    byId("dropName").textContent = name;
    byId("dropEmail").textContent = email;
    byId("viewName").textContent = name;
    byId("viewEmail").textContent = email;

    byId("viewUsername").textContent = account.profile?.username || "—";
    byId("viewPhone").textContent = getPhone() || "—";
    byId("viewGender").textContent =
        GENDER_LABELS[account.profile?.gender] || "—";

    byId("viewWinrate").textContent =
        account.winrate !== null && account.winrate > 0
            ? (account.winrate * 100).toFixed(1) + "%"
            : "—";

    setLevelBadges();
    setAvatar(getAvatarUrl());
}

// ─── PROFILE MODAL ───

function setFormMessage(text, isSuccess = false) {
    const msg = byId("profileFormMsg");

    msg.textContent = text;
    msg.classList.toggle("success", isSuccess);
}

function clearPendingAvatar() {
    if (account.previewUrl) {
        URL.revokeObjectURL(account.previewUrl);
    }

    account.pendingFile = null;
    account.previewUrl = null;
    byId("avatarInput").value = "";
}

function setProfileMode(mode) {
    const box = byId("profileModalBox");
    const editing = mode === "edit";

    box.classList.toggle("is-editing", editing);
    byId("profileModalTitle").textContent = editing ? "Edit Profile" : "My Profile";

    if (editing) {
        byId("profileNameInput").value = getDisplayName() === "No Name" ? "" : getDisplayName();
        byId("profileEmailInput").value = account.user?.email || "";
        byId("profileUsernameInput").value = account.profile?.username || "";
        byId("profileGenderInput").value = account.profile?.gender || "";
        byId("profilePhoneInput").value = getPhone();
        setFormMessage("");
        byId("profileNameInput").focus();
    } else {
        clearPendingAvatar();
        setAvatar(getAvatarUrl());
        setFormMessage("");
    }
}

function openProfileModal(mode) {
    byId("profileModal").style.display = "flex";
    setProfileMode(mode);
}

function closeProfileModal() {
    byId("profileModal").style.display = "none";
    setProfileMode("view");
}

async function uploadAvatar(file) {
    const extension = AVATAR_EXTENSIONS[file.type];
    const path = `players/${account.user.id}.${extension}`;

    const { error } = await supabase.storage
        .from(AVATAR_BUCKET)
        .upload(path, file, {
            contentType: file.type,
            upsert: true
        });

    if (error) throw error;

    const { data } = supabase.storage
        .from(AVATAR_BUCKET)
        .getPublicUrl(path);

    return `${data.publicUrl}?v=${Date.now()}`;
}

async function handleProfileSave(event) {
    event.preventDefault();

    const name = byId("profileNameInput").value.trim();
    const saveBtn = byId("profileSaveBtn");

    if (!name) {
        setFormMessage("Enter your full name.");
        return;
    }

    if (name.length > 80) {
        setFormMessage("Your name must be 80 characters or fewer.");
        return;
    }

    const username = byId("profileUsernameInput").value.trim();
    const gender = byId("profileGenderInput").value;
    const phone = normalizePhone(byId("profilePhoneInput").value.trim());

    if (username && !USERNAME_PATTERN.test(username)) {
        setFormMessage("Username must be 3 to 30 characters: letters, numbers, dots, or underscores.");
        return;
    }

    if (phone && !PHONE_PATTERN.test(phone)) {
        setFormMessage("Enter a valid mobile number: 09XXXXXXXXX or +639XXXXXXXXX.");
        return;
    }

    saveBtn.disabled = true;
    saveBtn.textContent = "Saving...";
    setFormMessage("");

    try {
        const updates = {
            full_name: name,
            username: username || null,
            gender: gender || null,
            contact_number: phone || null
        };

        if (account.pendingFile) {
            updates.avatar_url = await uploadAvatar(account.pendingFile);
        }

        const { error: authError } = await supabase.auth.updateUser({
            data: { full_name: name }
        });

        if (authError) throw authError;

        const { error } = await supabase
            .from("profiles")
            .update(updates)
            .eq("id", account.user.id);

        if (error) throw error;

        account.profile = { ...(account.profile || {}), ...updates };

        Promise.resolve(
            saveLog(
                "SETTINGS",
                updates.avatar_url
                    ? "Player profile information and picture updated."
                    : "Player profile information updated.",
                updates.username || account.user.email,
                "info"
            )
        ).catch((logError) => console.error("Log Error:", logError));

        clearPendingAvatar();
        renderAccount();
        setProfileMode("view");
    } catch (error) {
        console.error("Profile Save Error:", error);
        setFormMessage(
            error?.code === "23505"
                ? "That username is already taken. Try another one."
                : "Couldn't save your changes. Check your connection and try again."
        );
    } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = "Save changes";
    }
}

function handleAvatarSelected(event) {
    const file = event.target.files[0];

    if (!file) return;

    if (!AVATAR_EXTENSIONS[file.type]) {
        setFormMessage("Choose a PNG, JPG, or WebP image.");
        event.target.value = "";
        return;
    }

    if (file.size > MAX_AVATAR_BYTES) {
        setFormMessage("Your photo must be 2 MB or smaller.");
        event.target.value = "";
        return;
    }

    if (account.previewUrl) {
        URL.revokeObjectURL(account.previewUrl);
    }

    account.pendingFile = file;
    account.previewUrl = URL.createObjectURL(file);
    setAvatar(account.previewUrl);
    setFormMessage("");
}

// ─── ACCOUNT MENU ───

function initAccountMenu() {
    const menu = byId("accountMenu");
    const chip = byId("accountChip");
    const dropdown = byId("accountDropdown");

    const setOpen = (open) => {
        dropdown.classList.toggle("open", open);
        chip.setAttribute("aria-expanded", String(open));
    };

    chip.addEventListener("click", () => {
        setOpen(!dropdown.classList.contains("open"));
    });

    dropdown.querySelectorAll("[data-account-action]").forEach((item) => {
        item.addEventListener("click", () => {
            setOpen(false);
            openProfileModal(item.dataset.accountAction);
        });
    });

    document.addEventListener("click", (event) => {
        if (!menu.contains(event.target)) {
            setOpen(false);
        }
    });

    document.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return;

        if (dropdown.classList.contains("open")) {
            setOpen(false);
            chip.focus();
            return;
        }

        if (byId("profileModal").style.display === "flex") {
            closeProfileModal();
        }
    });

    byId("profileModalClose").addEventListener("click", closeProfileModal);
    byId("profileCloseBtn").addEventListener("click", closeProfileModal);
    byId("profileEditBtn").addEventListener("click", () => setProfileMode("edit"));
    byId("profileCancelBtn").addEventListener("click", () => setProfileMode("view"));
    byId("avatarChangeBtn").addEventListener("click", () => byId("avatarInput").click());
    byId("avatarInput").addEventListener("change", handleAvatarSelected);
    byId("profileForm").addEventListener("submit", handleProfileSave);

    byId("profilePhoneInput").addEventListener("input", (event) => {
        event.target.value = formatPhoneInput(event.target.value);
    });

    byId("profileModal").addEventListener("click", (event) => {
        if (event.target === byId("profileModal")) {
            closeProfileModal();
        }
    });
}

// ─── PAGE INIT ───

document.addEventListener("DOMContentLoaded", async () => {

    startClock();
    initAccountMenu();

    const {
        data: { session }
    } = await supabase.auth.getSession();

    if (!session) {
        window.location.href = "../auth/login.html";
        return;
    }

    const user = session.user;

    const { data: profile } = await supabase
        .from("profiles")
        .select("*")
        .eq("id", user.id)
        .single();

    const { data: assessment } = await supabase
        .from("player_assessments")
        .select("*")
        .eq("player_id", user.id)
        .order("assessed_at", { ascending: false })
        .limit(1);

    const latestAssessment = assessment?.[0] ?? null;

    const currentLevel =
        profile?.player_level && latestAssessment
            ? profile.player_level
            : null;

    account.user = user;
    account.profile = profile;
    account.level = currentLevel;
    account.winrate = profile?.winrate ?? null;

    renderAccount();

    await checkAndShowAnnouncements(user.id);
    await loadUserAnnouncements(user.id);
    await loadAssessmentHistory(user.id);

    const { data: actualCoaches } = await supabase
        .from("profiles")
        .select("id, full_name")
        .eq("role", "coach")
        .eq("status", "active");

    // ─── UNASSESSED STATE ───

    if (!currentLevel || currentLevel === "Not Qualified") {

        const list = byId("progressionList");
        const progressBar = byId("mainProgressBar");
        const progressText = byId("nextLevelStatus");
        const progressPercentLabel = byId("progressPercent");
        const container = byId("aiContent");
        const coachContainer = byId("coachList");

        if (list) {
            list.innerHTML = `
                <div class="req-item alert">
                    <i class='bx bx-info-circle'></i>
                    <span>
                        ${
                            currentLevel === "Not Qualified"
                                ? "You are Not Qualified yet. More practice needed before re-assessment."
                                : "You have not been assessed yet. Apply for an assessment batch to get your level."
                        }
                    </span>
                </div>
            `;
        }

        if (progressBar) {
            progressBar.style.width = "0%";
        }

        if (progressPercentLabel) {
            progressPercentLabel.textContent = "0%";
        }

        if (progressText) {
            progressText.textContent =
                currentLevel === "Not Qualified"
                    ? "Work on your basics before your next assessment."
                    : "Get assessed to start your journey.";
        }

        if (container) {
            container.innerHTML = `
                <div
                    class="ai-floating-bubble"
                    style="
                        background:var(--primary-pale);
                        padding:20px;
                        border-radius:15px;
                        border:1px solid var(--primary-light);
                    "
                >
                    <h4
                        style="
                            color:var(--primary);
                            display:flex;
                            align-items:center;
                            gap:8px;
                            margin-bottom:12px;
                        "
                    >
                        Skill Development Path
                    </h4>

                    <p
                        style="
                            font-size:14px;
                            color:var(--text-mid);
                            line-height:1.6;
                        "
                    >
                        ${
                            currentLevel === "Not Qualified"
                                ? "Focus on mastering the basics before your next assessment attempt."
                                : "Apply for a coach assessment to unlock your personalized performance path."
                        }
                    </p>
                </div>
            `;
        }

        if (coachContainer) {
            coachContainer.innerHTML = `
                <p style="font-size:13px;color:#6b7280;">
                    No recommendations yet — get assessed first.
                </p>
            `;
        }

        return;
    }

    // ─── ASSESSED STATE ───

    const getRequirements = () =>
        LEVEL_CONFIG[getTargetLevel(currentLevel)].requirements.map(req => ({
            ...req,
            score: latestAssessment
                ? (latestAssessment[req.key] || 0)
                : 0
        }));

    const renderLevelProgression = () => {

        const list = byId("progressionList");

        if (!list) return;

        const maxScorePerRequirement = 5;

        const passingPercentage =
            currentLevel === "Beginner"
                ? 60
                : currentLevel === "Intermediate"
                ? 75
                : currentLevel === "Advanced"
                ? 85
                : 60;

        const targetLevel = getTargetLevel(currentLevel);
        const requirements = getRequirements();

        const totalScore = requirements.reduce(
            (sum, req) => sum + Math.min(req.score || 0, maxScorePerRequirement),
            0
        );

        const maxScore = requirements.length * maxScorePerRequirement;

        const percentage =
            maxScore > 0
                ? Math.min(100, Math.round((totalScore / maxScore) * 100))
                : 0;

        list.innerHTML = requirements.map(req => {

            const score = req.score || 0;

            const bgColor =
                score >= 4
                    ? "done-green"
                    : score >= 3
                    ? "done-yellow"
                    : "pending";

            return `
                <div class="req-item ${bgColor}">
                    <i class='bx ${score >= 3 ? "bxs-check-circle" : "bx-circle"}'></i>

                    <span style="flex:1">
                        ${req.text}
                    </span>
                </div>
            `;
        }).join("");

        const progressBar = byId("mainProgressBar");
        const progressText = byId("nextLevelStatus");
        const progressPercentLabel = byId("progressPercent");

        if (progressBar) {
            progressBar.style.width = percentage + "%";
        }

        if (progressPercentLabel) {
            progressPercentLabel.textContent = percentage + "%";
        }

        if (progressText) {
            progressText.textContent =
                currentLevel === "Advanced"
                    ? `${percentage}% Level Mastery — Maintain your Advanced standing`
                    : `${percentage}% Level Mastery — Need ${passingPercentage}% to pass ${targetLevel}`;
        }
    };

    const renderCoaches = () => {

        const container = byId("coachList");

        if (!container) return;

        if (!actualCoaches?.length) {
            container.innerHTML = `
                <p style="font-size:13px;color:#6b7280;">
                    No coaches available right now.
                </p>
            `;
            return;
        }

        const sortedByScore = [...getRequirements()].sort((a, b) => a.score - b.score);

        const focusType = sortedByScore[0]?.type || "Overall";

        const primary = actualCoaches[0];
        const secondary = actualCoaches[1] || null;

        container.innerHTML = [primary, secondary]
            .filter(Boolean)
            .map((coach, i) => `
                <div class="coach-card">

                    <div
                        class="coach-avatar"
                        style="
                            width:48px;
                            height:48px;
                            border-radius:50%;
                            background:#dcfce7;
                            display:flex;
                            align-items:center;
                            justify-content:center;
                            font-size:20px;
                            font-weight:800;
                            color:#16a34a;
                            flex-shrink:0;
                        "
                    >
                        ${coach.full_name.charAt(0).toUpperCase()}
                    </div>

                    <div class="coach-info">
                        <h4>${coach.full_name}</h4>

                        <p>Certified Badminton Coach</p>

                        <span
                            class="coach-tag"
                            style="background:${i === 0 ? "var(--primary)" : "#64748b"}"
                        >
                            ${i === 0 ? "Focus: " + focusType : "Recommended"}
                        </span>
                    </div>

                </div>
            `)
            .join("");
    };

    const renderAIInsights = () => {

        const container = byId("aiContent");

        if (!container) return;

        const targetLevel = getTargetLevel(currentLevel);

        const weakTasks = [...getRequirements()]
            .sort((a, b) => a.score - b.score)
            .slice(0, 2);

        const heading =
            currentLevel === "Advanced"
                ? "Maintain your Advanced standing. Keep improving on:"
                : `To reach <b>${targetLevel}</b>, focus on your weakest skills:`;

        const weakList = weakTasks.map(task => `
            <div
                style="
                    background:white;
                    border-left:4px solid ${
                        task.score >= 4
                            ? "#16a34a"
                            : task.score >= 3
                            ? "#eab308"
                            : "#ef4444"
                    };
                    border-radius:8px;
                    padding:12px 14px;
                    margin-top:10px;
                "
            >
                <div
                    style="
                        font-weight:700;
                        font-size:14px;
                        color:var(--text-dark);
                    "
                >
                    ${task.text}
                </div>

                <div
                    style="
                        font-size:12px;
                        margin-top:4px;
                        color:#6b7280;
                    "
                >
                    Focus: <b>${task.type}</b>
                </div>

                <div
                    style="
                        margin-top:8px;
                        font-size:12px;
                        color:#475569;
                        background:#f8fafc;
                        border-radius:6px;
                        padding:8px 10px;
                        line-height:1.5;
                    "
                >
                    💡 <i>${getRandomTip(task.type)}</i>
                </div>
            </div>
        `).join("");

        container.innerHTML = `
            <div
                class="ai-floating-bubble"
                style="
                    background:var(--primary-pale);
                    padding:20px;
                    border-radius:15px;
                    border:1px solid var(--primary-light);
                "
            >
                <h4
                    style="
                        color:var(--primary);
                        display:flex;
                        align-items:center;
                        gap:8px;
                        margin-bottom:5px;
                    "
                >
                    Skill Development Path
                </h4>

                <p
                    style="
                        font-size:14px;
                        color:var(--text-mid);
                        line-height:1.6;
                        margin-bottom:4px;
                    "
                >
                    ${heading}
                </p>

                ${weakList}
            </div>
        `;
    };

    renderLevelProgression();
    renderCoaches();
    renderAIInsights();
});

// ─── ASSESSMENT HISTORY ───

async function loadAssessmentHistory(userId) {

    const container = byId("assessmentHistory");

    if (!container) return;

    const { data, error } = await supabase
        .from("player_assessments")
        .select(`
            *,
            coach:profiles!coach_id ( full_name )
        `)
        .eq("player_id", userId)
        .order("assessed_at", { ascending: false });

    if (error) {
        console.error("Assessment History Error:", error);
        return;
    }

    if (!data?.length) {
        container.innerHTML = `
            <p
                style="
                    grid-column:1/-1;
                    text-align:center;
                    padding:20px;
                    color:#94a3b8;
                "
            >
                No assessment history found.
            </p>
        `;
        return;
    }

    container.innerHTML = data.map(asmt => {

        const date = new Date(asmt.assessed_at).toLocaleDateString("en-PH", {
            year: "numeric",
            month: "short",
            day: "numeric"
        });

        return `
            <div
                class="ann-history-item"
                onclick="window.showAssessmentDetails(${asmt.id})"
            >
                <div class="ann-h-header">
                    <span class="ann-h-title"> Coach
                        ${asmt.coach?.full_name || "Admin"}
                    </span>

                    <span class="ann-h-date">
                        Assessment • ${date}
                    </span>
                </div>
            </div>
        `;
    }).join("");

    window.allAssessments = data;
}

// ─── ASSESSMENT DETAILS MODAL ───

window.showAssessmentDetails = (id) => {
    const asmt = window.allAssessments.find(
        a => Number(a.id) === Number(id)
    );

    if (!asmt) return;

    const body = byId("detailModalBody");

    const skillLabels = {
        basic_strokes: "Basic Strokes",
        basic_footwork: "Basic Footwork",
        proper_gripping: "Proper Gripping",
        rally_construction: "Rally Construction",
        stroke_consistency: "Stroke Consistency",
        net_play_accuracy: "Net Play Accuracy",
        shot_selection: "Shot Selection",
        positioning_awareness: "Positioning Awareness",
        stroke_mastery: "Stroke Mastery",
        precision_power: "Precision Power",
        footwork_speed: "Footwork Speed",
        strategies: "Strategies",
        deceptions: "Deceptions",
        recovery: "Recovery"
    };

    const level =
        asmt.level ||
        asmt.assessment_level ||
        asmt.player_level ||
        "Assessment";

    const coachName = asmt.coach?.full_name || "Admin";

    const date = new Date(asmt.assessed_at).toLocaleDateString("en-PH", {
        year: "numeric",
        month: "long",
        day: "numeric"
    });

    const skills = Object.entries(skillLabels).filter(([key]) =>
        asmt[key] !== null &&
        asmt[key] !== undefined &&
        asmt[key] > 0
    );

    const scoreHtml = skills.map(([key, label]) => {
        const score = asmt[key];

        return `
            <div class="assessment-skill">
                <span>${label}</span>
                <strong>${score} / 5</strong>
            </div>
        `;
    }).join("");

    body.innerHTML = `
        <div class="assessment-details">

            <div class="assessment-summary">

                <div class="assessment-level">
                    <span>Assessment Level</span>
                    <strong>${level}</strong>
                </div>

                <div class="assessment-meta">
                    <div>
                        <span>Coach</span>
                        <strong>${coachName}</strong>
                    </div>

                    <div>
                        <span>Date Assessed</span>
                        <strong>${date}</strong>
                    </div>
                </div>

            </div>

            <div class="assessment-section">

                <h4>Skill Assessment</h4>

                <div class="assessment-skills">
                    ${scoreHtml}
                </div>

            </div>

            ${
                asmt.coach_feedback
                    ? `
                        <div class="assessment-section remarks-section">
                            <h4>Coach Remarks</h4>

                            <div class="coach-remarks">
                                ${asmt.coach_feedback}
                            </div>
                        </div>
                    `
                    : ""
            }

        </div>
    `;

    byId("assessmentDetailModal").style.display = "flex";
};

window.closeAssessmentModal = () => {
    const modal = byId("assessmentDetailModal");

    if (modal) {
        modal.style.display = "none";
    }
};