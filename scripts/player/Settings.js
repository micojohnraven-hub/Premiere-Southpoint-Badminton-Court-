import { supabase } from "../supabase/supabaseClient.js";
import { saveLog } from "../../scripts/sysAdmin/sysLogs.js";

// ─── ALERTS ───

window.showAlert = function (message, type = "info") {
    document.getElementById("globalAlert")?.remove();

    const colors = {
        success: "#16a34a",
        error: "#ef4444",
        warning: "#f59e0b",
        info: "#2563eb"
    };

    const alert = document.createElement("div");

    alert.id = "globalAlert";
    alert.textContent = message;

    alert.style.cssText = `
        position:fixed;
        top:20px;
        right:20px;
        background:${colors[type] || colors.info};
        color:#fff;
        padding:12px 16px;
        border-radius:10px;
        box-shadow:0 10px 25px rgba(0,0,0,.15);
        z-index:99999;
        font-size:14px;
        font-weight:600;
        max-width:320px;
    `;

    document.body.appendChild(alert);
    setTimeout(() => alert.remove(), 3500);
};

// ─── INIT ───

document.addEventListener("DOMContentLoaded", async () => {
    const securityForm = document.getElementById("securityForm");

    const {
        data: { user },
        error: authError
    } = await supabase.auth.getUser();

    if (authError || !user) {
        window.location.href = "../../pages/auth/login.html";
        return;
    }

    const { data: profile } = await supabase
        .from("profiles")
        .select("*")
        .eq("id", user.id)
        .single();

    // ─── SECURITY ───

    if (securityForm) {
        securityForm.addEventListener("submit", async (e) => {
            e.preventDefault();

            const newPass =
                document.getElementById("newPassword")?.value || "";

            const confirmPass =
                document.getElementById("confirmPassword")?.value || "";

            if (!newPass || !confirmPass) {
                showAlert(
                    "Please fill in all password fields.",
                    "error"
                );
                return;
            }

            if (newPass !== confirmPass) {
                showAlert(
                    "Passwords do not match!",
                    "error"
                );
                return;
            }

            const passwordRegex =
                /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&.#_-])[A-Za-z\d@$!%*?&.#_-]{8,}$/;

            if (!passwordRegex.test(newPass)) {
                showAlert(
                    "Password must contain uppercase, lowercase, number, special character, and at least 8 characters.",
                    "error"
                );
                return;
            }

            const { error: passError } =
                await supabase.auth.updateUser({
                    password: newPass
                });

            if (passError) {
                showAlert(
                    "Error: " + passError.message,
                    "error"
                );
                return;
            }

            await saveLog(
                "AUTH",
                "Player password changed successfully.",
                profile?.username || user.email,
                "warning"
            );

            showAlert(
                "Password updated successfully!",
                "success"
            );

            securityForm.reset();
        });
    }

    document.querySelectorAll(".toggle-password").forEach((icon) => {
        icon.addEventListener("click", () => {
            const target = document.getElementById(icon.dataset.target);
            const isHidden = target.type === "password";

            target.type = isHidden ? "text" : "password";
            icon.classList.toggle("bx-hide", !isHidden);
            icon.classList.toggle("bx-show", isHidden);
        });
    });

    // ─── RESIDENT VERIFICATION ───

    const toggle = document.getElementById("residentToggle");
    const section = document.getElementById("proofUploadSection");
    const fileInput = document.getElementById("proofFile");
    const dropzone = document.getElementById("proofDropzone");
    const previewWrap = document.getElementById("proofPreviewWrap");
    const previewImg = document.getElementById("proofPreviewImg");
    const filenameEl = document.getElementById("proofFilename");
    const removeBtn = document.getElementById("removeProofBtn");
    const submitBtn = document.getElementById("residentSubmitBtn");
    const badge = document.getElementById("residentBadge");

    if (toggle) {
        const { data: existing } = await supabase
            .from("homeowner_verifications")
            .select("status")
            .eq("player_id", user.id)
            .maybeSingle();

        if (existing) {
            if (existing.status === "pending") {
                badge.textContent = "⏳ Pending Review";
                badge.style.display = "inline-flex";
                toggle.disabled = true;
            } else if (existing.status === "approved") {
                badge.textContent = "✓ Verified Homeowner";
                badge.style.display = "inline-flex";
                badge.className = "resident-status-badge verified";
                toggle.disabled = true;
                toggle.checked = true;
            } else if (existing.status === "rejected") {
                badge.textContent = "✗ Rejected — Resubmit";
                badge.style.display = "inline-flex";
            }
        }

        toggle.addEventListener("change", () => {
            section.classList.toggle(
                "visible",
                toggle.checked
            );

            if (!toggle.checked) {
                clearProof();
            }
        });

        fileInput.addEventListener("change", () => {
            if (fileInput.files.length) {
                handleFile(fileInput.files[0]);
            }
        });

        function handleFile(file) {
            if (file.size > 5 * 1024 * 1024) {
                showAlert(
                    "File is too large. Max 5MB.",
                    "error"
                );
                return;
            }

            filenameEl.textContent = file.name;
            submitBtn.disabled = false;
            dropzone.style.display = "none";
            previewWrap.classList.add("visible");

            if (file.type.startsWith("image/")) {
                const reader = new FileReader();

                reader.onload = (e) => {
                    previewImg.src = e.target.result;
                    previewImg.style.display = "";
                };

                reader.readAsDataURL(file);
            } else {
                previewImg.src = "";
                previewImg.style.display = "none";
            }
        }

        function clearProof() {
            fileInput.value = "";
            previewWrap.classList.remove("visible");
            previewImg.src = "";
            previewImg.style.display = "";
            dropzone.style.display = "";
            filenameEl.textContent = "";
            submitBtn.disabled = true;
        }

        removeBtn.addEventListener("click", clearProof);

        document
            .getElementById("residentForm")
            ?.addEventListener("submit", async (e) => {
                e.preventDefault();

                if (!fileInput.files.length) {
                    showAlert(
                        "Please select a proof document.",
                        "error"
                    );
                    return;
                }

                const file = fileInput.files[0];

                submitBtn.textContent = "Uploading...";
                submitBtn.disabled = true;

                const fileExt = file.name.split(".").pop();

                const filePath =
                    `homeowner_proofs/${user.id}_${Date.now()}.${fileExt}`;

                const { error: uploadError } =
                    await supabase.storage
                        .from("proofs")
                        .upload(filePath, file, {
                            upsert: true
                        });

                if (uploadError) {
                    showAlert(
                        "Upload failed: " +
                        uploadError.message,
                        "error"
                    );

                    submitBtn.textContent =
                        "Submit for Verification";

                    submitBtn.disabled = false;
                    return;
                }

                const { data: urlData } =
                    supabase.storage
                        .from("proofs")
                        .getPublicUrl(filePath);

                const { error: dbError } =
                    await supabase
                        .from("homeowner_verifications")
                        .upsert({
                            player_id: user.id,
                            status: "pending",
                            proof_url: urlData.publicUrl,
                            submitted_at: new Date().toISOString()
                        }, {
                            onConflict: "player_id"
                        });

                if (dbError) {
                    showAlert(
                        "Submission failed: " +
                        dbError.message,
                        "error"
                    );

                    submitBtn.textContent =
                        "Submit for Verification";

                    submitBtn.disabled = false;
                    return;
                }

                await saveLog(
                    "SETTINGS",
                    "Player submitted homeowner verification for admin review.",
                    profile?.username || user.email,
                    "info"
                );

                badge.textContent = "⏳ Pending Review";
                badge.style.display = "inline-flex";

                submitBtn.textContent = "Submitted!";
                toggle.disabled = true;

                section.classList.remove("visible");

                showAlert(
                    "Verification submitted successfully. Pending admin review.",
                    "success"
                );
            });
    }
});