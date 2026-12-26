const sb = window.supabase.createClient(
  window.SUPABASE_CONFIG.url,
  window.SUPABASE_CONFIG.anonKey
);
window.sb = sb;
const TASK_SUBTYPES = {
  task1: [
    "Line", "Bar", "Pie", "Table", "Mixed",
    "Process", "Map", "Floor Plan", "Life Cycle", "Natural Cycle"
  ],
  task2: [
    "Agree or Disagree", "Discuss Both Views", "Positive or Negative",
    "Advantages vs Disadvantages", "Cause and Effect", "Cause and Solution",
    "Problems and Solutions", "Mixed"
  ]
};

let currentProfile = null;
let assignments = [];
let tabSwitchCount = 0;
let tabAwaySeconds = 0;
let awayStart = null;
let writingSeconds = 0;
let activeSubmissionForGrade = null;
let staffProfiles = [];
let assignmentClassesMap = {};
let studentSubmissionsCache = [];
let resultsSubmissionsCache = [];

function stripVietnamese(str) {
  return (str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .replace(/\s+/g, " ")
    .trim();
}

function toVirtualEmail(username) {
  const raw = (username || "").trim().toLowerCase();
  if (raw.includes("@")) return raw;
  const clean = stripVietnamese(raw).replace(/[^a-z0-9._-]/g, "_");
  return `${clean}@${window.SUPABASE_CONFIG.virtualDomain || "cobinh.com"}`;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatDuration(sec) {
  const s = Number(sec || 0);
  return `${Math.floor(s / 60)}p ${s % 60}s`;
}

function lockEssayCopyPaste() {
  const el = document.getElementById("essayInput");
  if (!el || el.dataset.cpLocked === "1") return;
  el.dataset.cpLocked = "1";

  let warnEl = document.getElementById("cpWarning");
  if (!warnEl) {
    warnEl = document.createElement("div");
    warnEl.id = "cpWarning";
    warnEl.style.cssText = "color:#dc2626;font-size:13px;margin-top:4px;min-height:18px;font-weight:500;";
    el.insertAdjacentElement("afterend", warnEl);
  }

  let timer = null;
  const showWarn = (msg) => {
    warnEl.textContent = msg;
    clearTimeout(timer);
    timer = setTimeout(() => {
      warnEl.textContent = "";
    }, 3000);
  };

  el.addEventListener("paste", (e) => {
    e.preventDefault();
    showWarn("Không được phép dán (Paste) văn bản vào bài viết!");
  });

  el.addEventListener("copy", (e) => {
    e.preventDefault();
    showWarn("Không được phép sao chép (Copy) trong bài viết!");
  });

  el.addEventListener("cut", (e) => {
    e.preventDefault();
    showWarn("Không được phép cắt (Cut) văn bản!");
  });

  el.addEventListener("drop", (e) => {
    e.preventDefault();
    showWarn("Không được phép kéo thả văn bản vào ô bài viết!");
  });

  el.addEventListener("contextmenu", (e) => {
    e.preventDefault();
  });

  el.addEventListener("keydown", (e) => {
    const key = (e.key || "").toLowerCase();
    if ((e.ctrlKey || e.metaKey) && (key === "v" || key === "c" || key === "x")) {
      e.preventDefault();
      showWarn("Không được dùng phím tắt Copy/Paste trong bài làm!");
    }
  });
}

function previewUsername() {
  const regSel = document.getElementById("regClass");
  const cls = regSel && regSel.value ? regSel.selectedOptions[0]?.textContent || "" : "";
  const name = stripVietnamese(document.getElementById("regFullName")?.value || "");
  const target = document.getElementById("regUsernamePreview");
  if (target) target.textContent = cls && name ? `${cls}_${name}` : "-";
}

function checkPasswordMatch() {
  const pw = document.getElementById("regPassword")?.value || "";
  const confirmPw = document.getElementById("regPasswordConfirm")?.value || "";
  const msg = document.getElementById("regPasswordMatchMsg");
  if (!msg) return true;
  if (!confirmPw) { msg.textContent = ""; msg.style.color = ""; return false; }
  if (pw === confirmPw) { msg.textContent = "Mật khẩu khớp."; msg.style.color = "#15803d"; return true; }
  msg.textContent = "Mật khẩu nhập lại chưa khớp."; msg.style.color = "#b91c1c"; return false;
}

function populateSubtypeSelect() {
  const taskType = document.getElementById("newTaskType")?.value || "task1";
  const sel = document.getElementById("newSubtype");
  if (!sel) return;
  sel.innerHTML = "";
  (TASK_SUBTYPES[taskType] || []).forEach((sub) => sel.add(new Option(sub, sub)));
}

function toggleTask1ImageField() {
  const isTask1 = (document.getElementById("newTaskType")?.value || "task1") === "task1";
  document.getElementById("task1ImageBox")?.classList.toggle("hidden", !isTask1);
  if (!isTask1) {
    const inp = document.getElementById("newImageFile");
    const prev = document.getElementById("newImagePreview");
    if (inp) inp.value = "";
    if (prev) { prev.src = ""; prev.classList.add("hidden"); }
  }
}

function previewAssignmentImage() {
  const file = document.getElementById("newImageFile")?.files?.[0];
  const prev = document.getElementById("newImagePreview");
  if (!prev) return;
  if (!file) { prev.src = ""; prev.classList.add("hidden"); return; }
  prev.src = URL.createObjectURL(file);
  prev.classList.remove("hidden");
}

function syncBankSubtypeFilter() {
  const taskFilter = document.getElementById("bankTaskFilter")?.value || "all";
  const subSel = document.getElementById("bankSubtypeFilter");
  if (!subSel) return;
  const list = taskFilter === "all"
    ? [...TASK_SUBTYPES.task1, ...TASK_SUBTYPES.task2]
    : (TASK_SUBTYPES[taskFilter] || []);
  subSel.innerHTML = '<option value="all">Tất cả dạng</option>';
  [...new Set(list)].forEach((sub) => subSel.add(new Option(sub, sub)));
}

function switchAuthTab(tab) {
  document.getElementById("loginForm").classList.toggle("hidden", tab !== "login");
  document.getElementById("registerForm").classList.toggle("hidden", tab !== "register");
  document.getElementById("tabLogin").classList.toggle("active", tab === "login");
  document.getElementById("tabRegister").classList.toggle("active", tab === "register");
  setAuthMsg("");
}

async function initClasses() {
  const regSel = document.getElementById("regClass");
  const multiSel = document.getElementById("newClasses");
  if (!window.SUPABASE_CONFIG?.url || !window.SUPABASE_CONFIG?.anonKey) {
    return setAuthMsg("Thiếu cấu hình Supabase trong config.js.");
  }
  const { data, error } = await sb.from("classes").select("id,name").order("name");
  if (error) return setAuthMsg("Không tải được danh sách lớp: " + error.message);

  if (regSel) {
    regSel.innerHTML = '<option value="">-- Chọn lớp --</option>';
    (data || []).forEach((c) => regSel.add(new Option(c.name, c.id)));
    regSel.onchange = previewUsername;
  }
  if (multiSel) {
    multiSel.innerHTML = "";
    (data || []).forEach((c) => multiSel.add(new Option(c.name, c.id)));
  }
  previewUsername();
}

async function login() {
  const username = document.getElementById("loginUsername").value.trim();
  const password = document.getElementById("loginPassword").value;
  if (!username || !password) return setAuthMsg("Vui lòng nhập đầy đủ username và mật khẩu.");
  const { error } = await sb.auth.signInWithPassword({ email: toVirtualEmail(username), password });
  if (error) return setAuthMsg("Đăng nhập thất bại: " + error.message);
  await loadSession();
}

async function registerStudent() {
  const regSel = document.getElementById("regClass");
  const classId = regSel.value;
  const className = classId ? regSel.selectedOptions[0]?.textContent || "" : "";
  const fullName = document.getElementById("regFullName").value.trim();
  const password = document.getElementById("regPassword").value;
  const passwordConfirm = document.getElementById("regPasswordConfirm")?.value || "";

  if (!classId) return setAuthMsg("Vui lòng chọn lớp.");
  if (!fullName || password.length < 6) return setAuthMsg("Nhập đủ họ tên và mật khẩu (ít nhất 6 ký tự).");
  if (password !== passwordConfirm) { checkPasswordMatch(); return setAuthMsg("Mật khẩu nhập lại không khớp."); }

  const username = `${className}_${stripVietnamese(fullName)}`;
  const { data, error } = await sb.auth.signUp({ email: toVirtualEmail(username), password });
  if (error) return setAuthMsg("Lỗi đăng ký: " + error.message);

  if (data.user) {
    const { error: pErr } = await sb.from("profiles").insert({
      id: data.user.id, username, display_name: fullName, role: "student", class_id: classId, status: "pending"
    });
    if (pErr) return setAuthMsg("Lỗi tạo hồ sơ: " + pErr.message);
  }
  document.getElementById("regPassword").value = "";
  if (document.getElementById("regPasswordConfirm")) document.getElementById("regPasswordConfirm").value = "";
  checkPasswordMatch();
  setAuthMsg(`Đã gửi đăng ký (${username}). Vui lòng chờ Admin duyệt.`);
}

async function renderSpeakingTab() {
  const container = document.getElementById("viewSpeaking") || document.getElementById("speaking-view");
  if (!container || !currentProfile) return;

  const userPayload = {
    id: currentProfile.id,
    email: currentProfile.username ? toVirtualEmail(currentProfile.username) : "",
    full_name: currentProfile.display_name,
    role: currentProfile.role,
    class_name: currentProfile.classes?.name || ""
  };
  window.currentUser = userPayload;

  if (!window.SpeakingPortal) {
    container.innerHTML = "<p>Chưa tải được module Speaking (<code>/speaking.js</code>).</p>";
    return;
  }

  const isStaff = ["admin", "moderator", "teacher", "gv"].includes(currentProfile.role);
  if (isStaff) {
    await window.SpeakingPortal.renderAdminView(container, userPayload);
  } else {
    await window.SpeakingPortal.renderStudentView(container, userPayload);
  }
}

async function loadSession() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return;

  const { data: profile, error } = await sb.from("profiles").select("*, classes(name)").eq("id", session.user.id).single();
  if (error || !profile) return setAuthMsg("Không tìm thấy hồ sơ tài khoản.");
  if (profile.role === "student" && profile.status !== "approved") {
    await sb.auth.signOut();
    return setAuthMsg(`Tài khoản đang ở trạng thái: ${profile.status}. Chờ Admin duyệt.`);
  }

  currentProfile = profile;
  window.currentUser = {
    id: profile.id,
    email: session.user.email || "",
    full_name: profile.display_name,
    role: profile.role,
    class_name: profile.classes?.name || ""
  };
  window.dispatchEvent(new CustomEvent("cobinh:user-ready", { detail: window.currentUser }));

  document.getElementById("authSection").classList.add("hidden");
  document.getElementById("appSection").classList.remove("hidden");
  document.getElementById("userBar").classList.remove("hidden");
  document.getElementById("displayNameBadge").textContent =
    `${profile.display_name} (${profile.role}${profile.classes?.name ? " - " + profile.classes.name : ""})`;

  const isStudent = profile.role === "student";
  const isStaff = ["admin", "moderator"].includes(profile.role);

  document.getElementById("navWriting")?.classList.toggle("hidden", !isStudent);
  document.getElementById("navStats")?.classList.toggle("hidden", !isStudent);
  document.getElementById("navSpeaking")?.classList.remove("hidden");
  document.getElementById("navStaff")?.classList.toggle("hidden", !isStaff);
  document.getElementById("navQueue")?.classList.toggle("hidden", !isStaff);
  document.getElementById("navBank")?.classList.toggle("hidden", !isStaff);
  document.getElementById("navResults")?.classList.toggle("hidden", !isStaff);
  document.getElementById("navAdmin")?.classList.toggle("hidden", profile.role !== "admin");

  await loadAssignments();

  if (isStudent) {
    lockEssayCopyPaste();
    switchNav("writing");
    await loadRecentStats();
  } else {
    populateSubtypeSelect();
    toggleTask1ImageField();
    syncBankSubtypeFilter();
    await loadStaffContext();
    await loadGradingQueue();
    renderAssignmentBank();
    await loadAssignmentResults();
    switchNav("queue");
    if (profile.role === "admin") await loadProfiles();
  }
}

async function switchNav(view) {
  if (currentProfile && currentProfile.role !== "student" && (view === "writing" || view === "stats")) {
    view = "queue";
  }
  ["writing", "stats", "speaking", "staff", "queue", "bank", "results", "admin"].forEach((v) => {
    const cap = v[0].toUpperCase() + v.slice(1);
    document.getElementById("view" + cap)?.classList.toggle("hidden", v !== view);
    document.getElementById("nav" + cap)?.classList.toggle("active", v === view);
  });

  if (view === "speaking") {
    await renderSpeakingTab();
  }
}

function updateWordCount() {
  const text = document.getElementById("essayInput").value.trim();
  document.getElementById("wordCount").textContent = text ? text.split(/\s+/).length : 0;
}

setInterval(() => {
  if (currentProfile?.role === "student" && !document.hidden) {
    const vw = document.getElementById("viewWriting");
    if (vw && !vw.classList.contains("hidden")) {
      writingSeconds += 1;
      const el = document.getElementById("writingClock");
      if (el) el.textContent = formatDuration(writingSeconds);
    }
  }
}, 1000);

document.addEventListener("visibilitychange", () => {
  if (!currentProfile || currentProfile.role !== "student") return;
  if (document.hidden) { tabSwitchCount += 1; awayStart = Date.now(); }
  else if (awayStart) { tabAwaySeconds += Math.round((Date.now() - awayStart) / 1000); awayStart = null; }
  document.getElementById("tabCount").textContent = tabSwitchCount;
  document.getElementById("tabSeconds").textContent = tabAwaySeconds;
});

async function loadAssignments() {
  const { data } = await sb.from("assignments").select("*").order("created_at", { ascending: false });
  assignments = data || [];
  const sel = document.getElementById("assignmentSelect");
  if (sel) {
    sel.innerHTML = "";
    assignments.forEach((a) => sel.add(new Option(`${a.title} (${(a.task_type || "").toUpperCase()} - ${a.subtype || "General"})`, a.id)));
    if (assignments.length) await loadSelectedAssignment();
  }
  const resSel = document.getElementById("resultsAssignmentSelect");
  if (resSel) {
    resSel.innerHTML = "";
    assignments.forEach((a) => resSel.add(new Option(`${a.title} (${(a.task_type || "").toUpperCase()} - ${a.subtype || "General"})`, a.id)));
  }
}

async function loadSelectedAssignment() {
  const id = document.getElementById("assignmentSelect")?.value;
  const a = assignments.find((x) => x.id === id);
  if (!a) return;

  document.getElementById("assignTitle").textContent = a.title;
  document.getElementById("assignPrompt").textContent = a.prompt;
  document.getElementById("assignHints").textContent = a.hints || "Không có";
  document.getElementById("assignReq").textContent = a.requirements || "Không có";

  const imgEl = document.getElementById("assignImage");
  if (imgEl) {
    if (a.image_url) {
      imgEl.onerror = () => imgEl.classList.add("hidden");
      imgEl.src = a.image_url;
      imgEl.classList.remove("hidden");
    } else {
      imgEl.src = "";
      imgEl.classList.add("hidden");
    }
  }

  if (currentProfile?.class_id) {
    const { data: stats } = await sb.rpc("get_class_stats", { p_assignment_id: a.id, p_class_id: currentProfile.class_id });
    const row = stats?.[0];
    document.getElementById("classStatsBox").textContent = row && row.total_graded > 0
      ? `TB: ${row.avg_score} | Cao nhất: ${row.max_score} | Thấp nhất: ${row.min_score} (${row.total_graded} bài đã publish)`
      : "Chưa có thống kê lớp cho đề này.";
  }
}

async function saveSubmission(status) {
  const assignmentId = document.getElementById("assignmentSelect").value;
  const content = document.getElementById("essayInput").value;
  const wordCount = content.trim() ? content.trim().split(/\s+/).length : 0;

  const { data: existing } = await sb
    .from("submissions")
    .select("attempt_number, status, final_overall, first_attempt_score, first_attempt_submitted_at, submitted_at")
    .eq("assignment_id", assignmentId)
    .eq("student_id", currentProfile.id)
    .maybeSingle();

  let attemptNumber = existing?.attempt_number || 1;
  let firstScore = existing?.first_attempt_score ?? null;
  let firstDate = existing?.first_attempt_submitted_at ?? null;

  if (status === "submitted" && existing?.status === "published") {
    attemptNumber = (existing.attempt_number || 1) + 1;
    firstScore = existing.first_attempt_score ?? existing.final_overall ?? null;
    firstDate = existing.first_attempt_submitted_at ?? existing.submitted_at ?? null;
  }

  const { error } = await sb.from("submissions").upsert({
    assignment_id: assignmentId,
    student_id: currentProfile.id,
    class_id: currentProfile.class_id,
    content,
    word_count: wordCount,
    writing_seconds: writingSeconds,
    attempt_number: attemptNumber,
    first_attempt_score: firstScore,
    first_attempt_submitted_at: firstDate,
    status,
    tab_switch_count: tabSwitchCount,
    tab_away_seconds: tabAwaySeconds,
    submitted_at: status === "submitted" ? new Date().toISOString() : null,
    updated_at: new Date().toISOString()
  }, { onConflict: "assignment_id,student_id" });

  document.getElementById("subStatus").textContent = error
    ? "Lỗi: " + error.message
    : status === "submitted" ? "Đã nộp bài!" : "Đã lưu nháp.";

  await loadRecentStats();
  if (status === "submitted") switchNav("stats");
}

async function loadRecentStats() {
  const { data } = await sb.from("submissions").select("*, assignments(title)")
    .eq("student_id", currentProfile.id).order("updated_at", { ascending: false }).limit(10);
  studentSubmissionsCache = data || [];

  const tbody = document.getElementById("recentTable");
  if (!tbody) return;
  tbody.innerHTML = "";
  studentSubmissionsCache.forEach((s) => {
    const pub = s.status === "published";
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${escapeHtml(s.assignments?.title || "")}</td>
      <td>${pub ? (s.final_tr ?? "-") : "-"}</td>
      <td>${pub ? (s.final_cc ?? "-") : "-"}</td>
      <td>${pub ? (s.final_lr ?? "-") : "-"}</td>
      <td>${pub ? (s.final_gra ?? "-") : "-"}</td>
      <td><strong>${pub ? (s.final_overall ?? "-") : "-"}</strong></td>
      <td>${escapeHtml(s.status)}</td>
      <td><button onclick="openStudentReview('${s.id}')">Xem bài &amp; chấm</button></td>
    `;
    tbody.appendChild(tr);
  });

  const latestPub = studentSubmissionsCache.find((s) => s.status === "published");
  document.getElementById("publishedFeedbackBox").innerHTML = latestPub
    ? `<p><strong>Nhận xét:</strong> ${escapeHtml(latestPub.teacher_feedback || "Chưa có nhận xét.")}</p>
       <div class="essay-box">${escapeHtml(latestPub.final_upgraded_essay || "Chưa có bài nâng cấp.")}</div>`
    : "Chưa có bài được publish.";

  if (latestPub) openStudentReview(latestPub.id);
}

function openStudentReview(submissionId) {
  const s = studentSubmissionsCache.find((x) => x.id === submissionId);
  if (!s) return;
  const pub = s.status === "published";
  const sample = s.ai_draft?.sample_essay || "";
  document.getElementById("studentReviewPanel").classList.remove("hidden");
  document.getElementById("studentReviewTitle").textContent = `Bài làm: ${s.assignments?.title || ""}`;
  document.getElementById("studentReviewMeta").textContent =
    `Trạng thái: ${s.status} | Số từ: ${s.word_count ?? 0} | Thời gian viết: ${formatDuration(s.writing_seconds)} | Overall: ${pub ? (s.final_overall ?? "-") : "-"}`;
  document.getElementById("studentReviewEssay").textContent = s.content || "(Trống)";
  document.getElementById("studentReviewFeedback").textContent = pub
    ? (s.teacher_feedback || "Không có nhận xét.")
    : "Bài chưa được Publish nên chưa hiển thị nhận xét.";
  document.getElementById("studentReviewUpgraded").textContent = pub
    ? (s.final_upgraded_essay || "Không có bài nâng cấp.")
    : "Bài chưa được Publish.";
  document.getElementById("studentReviewSample").textContent = pub
    ? (sample || "Không có bài mẫu.")
    : "Bài chưa được Publish.";
}

function closeStudentReview() {
  document.getElementById("studentReviewPanel").classList.add("hidden");
}

async function uploadTask1Image(file) {
  const ext = (file.name.split(".").pop() || "png").toLowerCase().replace(/[^a-z0-9]/g, "");
  const path = `task1/${currentProfile.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const { error } = await sb.storage.from("assignment-images").upload(path, file, { cacheControl: "3600", upsert: false });
  if (error) throw new Error("Lỗi tải ảnh: " + error.message);
  return sb.storage.from("assignment-images").getPublicUrl(path).data.publicUrl;
}

async function createAssignment() {
  const taskType = document.getElementById("newTaskType").value;
  const subtype = document.getElementById("newSubtype").value;
  const title = document.getElementById("newTitle").value.trim();
  const prompt = document.getElementById("newPrompt").value.trim();
  const hints = document.getElementById("newHints").value.trim();
  const requirements = document.getElementById("newReq").value.trim();
  const selectedClasses = [...document.getElementById("newClasses").selectedOptions].map((o) => o.value);
  const file = document.getElementById("newImageFile")?.files?.[0];

  if (!title || !prompt) return alert("Vui lòng nhập đủ Tiêu đề và Đề bài.");
  if (taskType === "task1" && !file) return alert("Đề Task 1 cần tải ảnh lên.");

  let imageUrl = null;
  if (taskType === "task1" && file) {
    try { imageUrl = await uploadTask1Image(file); } catch (e) { return alert(e.message); }
  }

  const { data, error } = await sb.from("assignments").insert({
    skill: "writing", task_type: taskType, subtype, title, prompt, hints, requirements,
    image_url: imageUrl, created_by: currentProfile.id
  }).select().single();
  if (error) return alert("Lỗi tạo đề: " + error.message);

  if (selectedClasses.length) {
    await sb.from("assignment_classes").insert(selectedClasses.map((class_id) => ({ assignment_id: data.id, class_id })));
  }

  document.getElementById("newTitle").value = "";
  document.getElementById("newPrompt").value = "";
  document.getElementById("newHints").value = "";
  document.getElementById("newReq").value = "";
  if (document.getElementById("newImageFile")) document.getElementById("newImageFile").value = "";
  previewAssignmentImage();

  alert("Đã giao bài!");
  await loadAssignments();
  await loadStaffContext();
  renderAssignmentBank();
}

async function loadStaffContext() {
  const { data: profiles } = await sb.from("profiles").select("id, username, display_name, role, status, class_id, classes(name)").order("display_name");
  staffProfiles = profiles || [];

  const { data: links } = await sb.from("assignment_classes").select("assignment_id, class_id, classes(name)");
  assignmentClassesMap = {};
  (links || []).forEach((l) => {
    assignmentClassesMap[l.assignment_id] = assignmentClassesMap[l.assignment_id] || [];
    assignmentClassesMap[l.assignment_id].push(l.classes?.name || l.class_id);
  });

  const { data: classes } = await sb.from("classes").select("id,name").order("name");
  const reassignSel = document.getElementById("reassignClasses");
  const resultsClassSel = document.getElementById("resultsClassFilter");
  if (reassignSel) { reassignSel.innerHTML = ""; (classes || []).forEach((c) => reassignSel.add(new Option(c.name, c.id))); }
  if (resultsClassSel) {
    resultsClassSel.innerHTML = '<option value="all">Tất cả lớp</option>';
    (classes || []).forEach((c) => resultsClassSel.add(new Option(c.name, c.id)));
  }
}

async function loadGradingQueue() {
  const filter = document.getElementById("queueFilterStatus")?.value || "active";
  let query = sb.from("submissions")
    .select("*, assignments(title, task_type, subtype, prompt), profiles!submissions_student_id_fkey(display_name, username), classes(name)")
    .order("submitted_at", { ascending: false, nullsFirst: false });

  if (filter === "active") query = query.in("status", ["submitted", "grading"]);
  else query = query.eq("status", filter);

  const { data, error } = await query;
  const tbody = document.getElementById("queueTable");
  if (!tbody) return;
  tbody.innerHTML = "";
  if (error) { tbody.innerHTML = `<tr><td colspan="10">Lỗi: ${escapeHtml(error.message)}</td></tr>`; return; }

  const graders = staffProfiles.filter((p) => ["admin", "moderator"].includes(p.role) && p.status === "approved");
  window.__queueCache = data || [];

  (data || []).forEach((s) => {
    const opts = ['<option value="">-- Chưa gán --</option>'].concat(
      graders.map((g) => `<option value="${g.id}" ${s.assigned_grader_id === g.id ? "selected" : ""}>${escapeHtml(g.display_name)} (${g.role})</option>`)
    ).join("");
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${escapeHtml(s.profiles?.display_name || s.profiles?.username || "")}</td>
      <td>${escapeHtml(s.classes?.name || "-")}</td>
      <td>${escapeHtml(s.assignments?.title || "")}</td>
      <td>Lần ${s.attempt_number || 1}</td>
      <td>${formatDuration(s.writing_seconds)}</td>
      <td>${s.word_count ?? 0}</td>
      <td>${s.tab_switch_count ?? 0} (${s.tab_away_seconds ?? 0}s)</td>
      <td><select onchange="assignGrader('${s.id}', this.value)">${opts}</select></td>
      <td>${escapeHtml(s.status)}</td>
      <td><button class="primary" onclick="openGrader('${s.id}')">Chấm</button></td>
    `;
    tbody.appendChild(tr);
  });
}

async function assignGrader(submissionId, graderId) {
  const { error } = await sb.from("submissions")
    .update({ assigned_grader_id: graderId || null, status: graderId ? "grading" : "submitted" })
    .eq("id", submissionId);
  if (error) alert("Lỗi phân công: " + error.message);
  else await loadGradingQueue();
}

function calcOverallInput() {
  const nums = ["gradeTR", "gradeCC", "gradeLR", "gradeGRA"].map((id) => parseFloat(document.getElementById(id)?.value));
  const valid = nums.filter((n) => !Number.isNaN(n));
  const overall = valid.length === 4 ? Math.round((valid.reduce((a, b) => a + b, 0) / 4) * 2) / 2 : null;
  const el = document.getElementById("gradeOverallPreview");
  if (el) el.textContent = overall ?? "-";
  return overall;
}

function buildHighlightedHtml(essayText, errors = []) {
  let html = escapeHtml(essayText || "");
  (errors || []).forEach((err) => {
    if (!err?.original) return;
    const safeOrig = escapeHtml(err.original);
    const bg = err.type === "spelling" ? "#fee2e2" : "#fef3c7";
    const border = err.type === "spelling" ? "#ef4444" : "#f59e0b";
    html = html.replace(
      safeOrig,
      `<mark style="background:${bg};border-bottom:2px solid ${border};padding:0 2px;" title="${escapeHtml(err.note || "")}">${safeOrig}</mark>`
    );
  });
  return html;
}

function renderAiErrors(errors = []) {
  const el = document.getElementById("aiErrorList");
  if (!el) return;
  el.innerHTML = (errors || []).length
    ? errors.map((e) =>
        `<div style="margin-bottom:8px;">
          <strong>[${escapeHtml(e.type || "lỗi")}]</strong>
          <span style="text-decoration:line-through;color:#b91c1c;">${escapeHtml(e.original || "")}</span>
          → <strong style="color:#15803d;">${escapeHtml(e.suggestion || "")}</strong>
          <div class="muted">${escapeHtml(e.note || "")}</div>
        </div>`
      ).join("")
    : '<span class="muted">Chưa có lỗi nổi bật hoặc chưa chạy AI.</span>';
}

function applyAiDraftToForm(draft, s) {
  document.getElementById("gradeTR").value = s.final_tr ?? draft.tr ?? "";
  document.getElementById("gradeCC").value = s.final_cc ?? draft.cc ?? "";
  document.getElementById("gradeLR").value = s.final_lr ?? draft.lr ?? "";
  document.getElementById("gradeGRA").value = s.final_gra ?? draft.gra ?? "";
  calcOverallInput();
  document.getElementById("gradeFeedback").value = s.teacher_feedback || draft.feedback || "";
  document.getElementById("gradeUpgraded").value = s.final_upgraded_essay || draft.upgraded_essay || "";
  document.getElementById("gradeSample").value = draft.sample_essay || "";
  document.getElementById("graderEssay").innerHTML = buildHighlightedHtml(s.content || "", draft.errors || []);
  renderAiErrors(draft.errors || []);
}

async function runAiAutoGrade(force = false) {
  if (!activeSubmissionForGrade) return;
  const s = activeSubmissionForGrade;
  const statusEl = document.getElementById("aiGradeStatus");

  if (!force && s.ai_draft) {
    applyAiDraftToForm(s.ai_draft, s);
    if (statusEl) statusEl.textContent = "Đã tải bản nháp AI.";
    return;
  }

  if (statusEl) statusEl.textContent = "Đang cho AI chấm...";
  try {
    const res = await fetch("/api/grade-writing", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: s.assignments?.title || "",
        taskType: s.assignments?.task_type || "task1",
        subtype: s.assignments?.subtype || "",
        prompt: s.assignments?.prompt || "",
        essay: s.content || ""
      })
    });
    const draft = await res.json();
    if (!res.ok || draft.error) throw new Error(draft.error || "Lỗi gọi AI");

    s.ai_draft = draft;
    await sb.from("submissions").update({ ai_draft: draft }).eq("id", s.id);
    applyAiDraftToForm(draft, s);
    if (statusEl) statusEl.textContent = "AI đã chấm xong — cô có thể chỉnh sửa.";
  } catch (err) {
    if (statusEl) statusEl.textContent = "Lỗi AI: " + err.message;
  }
}

function openGrader(submissionId) {
  const s = (window.__queueCache || []).find((x) => x.id === submissionId);
  if (!s) return;
  activeSubmissionForGrade = s;
  document.getElementById("graderPanel").classList.remove("hidden");
  document.getElementById("graderTitle").textContent = `Chấm bài: ${s.profiles?.display_name || ""} — ${s.assignments?.title || ""}`;
  document.getElementById("graderMeta").textContent =
    `Lớp: ${s.classes?.name || "-"} | Lần ${s.attempt_number || 1} | Thời gian viết: ${formatDuration(s.writing_seconds)} | Số từ: ${s.word_count ?? 0} | Chuyển tab: ${s.tab_switch_count ?? 0} (${s.tab_away_seconds ?? 0}s)`;
  document.getElementById("graderEssay").textContent = s.content || "";
  document.getElementById("gradeTR").value = s.final_tr ?? "";
  document.getElementById("gradeCC").value = s.final_cc ?? "";
  document.getElementById("gradeLR").value = s.final_lr ?? "";
  document.getElementById("gradeGRA").value = s.final_gra ?? "";
  calcOverallInput();
  document.getElementById("gradeFeedback").value = s.teacher_feedback || "";
  document.getElementById("gradeUpgraded").value = s.final_upgraded_essay || "";
  document.getElementById("gradeSample").value = s.ai_draft?.sample_essay || "";
  renderAiErrors(s.ai_draft?.errors || []);
  runAiAutoGrade(false);
}

function closeGrader() {
  activeSubmissionForGrade = null;
  document.getElementById("graderPanel").classList.add("hidden");
}

async function saveGrade(publish) {
  if (!activeSubmissionForGrade) return;
  const nums = ["gradeTR", "gradeCC", "gradeLR", "gradeGRA"].map((id) => parseFloat(document.getElementById(id).value));
  const valid = nums.filter((n) => !Number.isNaN(n));
  const overall = valid.length === 4 ? Math.round((valid.reduce((a, b) => a + b, 0) / 4) * 2) / 2 : null;

  const updatedDraft = {
    ...(activeSubmissionForGrade.ai_draft || {}),
    sample_essay: document.getElementById("gradeSample").value
  };

  const { error } = await sb.from("submissions").update({
    final_tr: Number.isNaN(nums[0]) ? null : nums[0],
    final_cc: Number.isNaN(nums[1]) ? null : nums[1],
    final_lr: Number.isNaN(nums[2]) ? null : nums[2],
    final_gra: Number.isNaN(nums[3]) ? null : nums[3],
    final_overall: overall,
    teacher_feedback: document.getElementById("gradeFeedback").value.trim(),
    final_upgraded_essay: document.getElementById("gradeUpgraded").value,
    ai_draft: updatedDraft,
    status: publish ? "published" : "grading",
    published_at: publish ? new Date().toISOString() : null
  }).eq("id", activeSubmissionForGrade.id);

  if (error) return alert("Lỗi lưu điểm: " + error.message);
  alert(publish ? "Đã Publish kết quả!" : "Đã lưu nháp chấm.");
  closeGrader();
  await loadGradingQueue();
  await loadAssignmentResults();
}

function renderAssignmentBank() {
  const taskFilter = document.getElementById("bankTaskFilter")?.value || "all";
  const subFilter = document.getElementById("bankSubtypeFilter")?.value || "all";
  const tbody = document.getElementById("bankTable");
  if (!tbody) return;

  const rows = assignments.filter((a) => (taskFilter === "all" || a.task_type === taskFilter) && (subFilter === "all" || (a.subtype || "") === subFilter));
  tbody.innerHTML = "";
  rows.forEach((a, i) => {
    const clsList = (assignmentClassesMap[a.id] || []).join(", ") || "-";
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><input type="radio" name="bankPick" value="${a.id}" ${i === 0 ? "checked" : ""} /></td>
      <td>${escapeHtml((a.task_type || "").toUpperCase())}</td>
      <td>${escapeHtml(a.subtype || "Chưa phân loại")}</td>
      <td>${escapeHtml(a.title)}</td>
      <td>${escapeHtml(clsList)}</td>
      <td>${a.created_at ? new Date(a.created_at).toLocaleDateString("vi-VN") : "-"}</td>
    `;
    tbody.appendChild(tr);
  });
}

async function reassignSelectedAssignment() {
  const picked = document.querySelector('input[name="bankPick"]:checked')?.value;
  const classIds = [...document.getElementById("reassignClasses").selectedOptions].map((o) => o.value);
  if (!picked || !classIds.length) return alert("Chọn 1 đề và ít nhất 1 lớp.");

  const { error } = await sb.from("assignment_classes")
    .upsert(classIds.map((class_id) => ({ assignment_id: picked, class_id })), { onConflict: "assignment_id,class_id", ignoreDuplicates: true });
  if (error) return alert("Lỗi giao lại: " + error.message);
  alert("Đã giao lại đề!");
  await loadStaffContext();
  renderAssignmentBank();
}

async function loadAssignmentResults() {
  const assignmentId = document.getElementById("resultsAssignmentSelect")?.value;
  const classFilter = document.getElementById("resultsClassFilter")?.value || "all";
  const tbody = document.getElementById("resultsTable");
  if (!assignmentId || !tbody) return;

  let query = sb.from("submissions")
    .select("*, profiles!submissions_student_id_fkey(display_name, username), classes(name)")
    .eq("assignment_id", assignmentId)
    .order("final_overall", { ascending: false, nullsFirst: false });
  if (classFilter !== "all") query = query.eq("class_id", classFilter);

  const { data, error } = await query;
  tbody.innerHTML = "";
  if (error) return;

  resultsSubmissionsCache = data || [];
  const scores = resultsSubmissionsCache.map((x) => x.final_overall).filter((n) => typeof n === "number");
  const avg = scores.length ? (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1) : "-";
  document.getElementById("resultsSummary").textContent =
    `Tổng bài: ${resultsSubmissionsCache.length} | Đã có điểm: ${scores.length} | Điểm TB: ${avg}`;

  resultsSubmissionsCache.forEach((s) => {
    const attempt = s.attempt_number || 1;
    const prevInfo = attempt >= 2
      ? `${s.first_attempt_submitted_at ? new Date(s.first_attempt_submitted_at).toLocaleDateString("vi-VN") : "-"} / ${s.first_attempt_score ?? "-"}`
      : "-";
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${escapeHtml(s.classes?.name || "-")}</td>
      <td>${escapeHtml(s.profiles?.display_name || s.profiles?.username || "")}</td>
      <td>Lần ${attempt}</td>
      <td><strong>${s.final_overall ?? "-"}</strong></td>
      <td>${s.final_tr ?? "-"} / ${s.final_cc ?? "-"} / ${s.final_lr ?? "-"} / ${s.final_gra ?? "-"}</td>
      <td>${s.word_count ?? 0}</td>
      <td>${formatDuration(s.writing_seconds)}</td>
      <td>${escapeHtml(prevInfo)}</td>
      <td>${escapeHtml(s.status)}</td>
      <td><button onclick="openStaffReview('${s.id}')">Xem bài &amp; chấm</button></td>
    `;
    tbody.appendChild(tr);
  });
}

function openStaffReview(submissionId) {
  const s = resultsSubmissionsCache.find((x) => x.id === submissionId);
  if (!s) return;
  document.getElementById("staffReviewPanel").classList.remove("hidden");
  document.getElementById("staffReviewTitle").textContent =
    `${s.profiles?.display_name || s.profiles?.username || ""} (${s.classes?.name || "-"})`;
  document.getElementById("staffReviewMeta").textContent =
    `Lần ${s.attempt_number || 1} | Trạng thái: ${s.status} | Số từ: ${s.word_count ?? 0} | Thời gian viết: ${formatDuration(s.writing_seconds)} | Chuyển tab: ${s.tab_switch_count ?? 0} (${s.tab_away_seconds ?? 0}s)`;
  document.getElementById("staffReviewEssay").innerHTML = buildHighlightedHtml(s.content || "(Trống)", s.ai_draft?.errors || []);
  document.getElementById("staffReviewGrade").textContent =
    `Overall: ${s.final_overall ?? "-"} (TR: ${s.final_tr ?? "-"}, CC: ${s.final_cc ?? "-"}, LR: ${s.final_lr ?? "-"}, GRA: ${s.final_gra ?? "-"})\nNhận xét: ${s.teacher_feedback || "Chưa có nhận xét."}`;
  document.getElementById("staffReviewUpgraded").textContent = s.final_upgraded_essay || "Chưa có bài nâng cấp.";
  document.getElementById("staffReviewSample").textContent = s.ai_draft?.sample_essay || "Chưa có bài mẫu.";
}

function closeStaffReview() {
  document.getElementById("staffReviewPanel").classList.add("hidden");
}

async function addClass() {
  const name = document.getElementById("newClassName").value.trim();
  if (!name) return;
  const { error } = await sb.from("classes").insert({ name });
  if (error) return alert(error.message);
  document.getElementById("newClassName").value = "";
  await initClasses();
  await loadStaffContext();
  alert("Đã thêm lớp!");
}

async function loadProfiles() {
  const { data } = await sb.from("profiles").select("*, classes(name)").order("created_at", { ascending: false });
  const tbody = document.getElementById("profilesTable");
  tbody.innerHTML = "";
  (data || []).forEach((p) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${escapeHtml(p.username)}</td>
      <td>${escapeHtml(p.display_name)}</td>
      <td>${escapeHtml(p.role)}</td>
      <td>${escapeHtml(p.classes?.name || "-")}</td>
      <td>${escapeHtml(p.status)}</td>
      <td>${p.status === "pending" ? `<button onclick="setProfileStatus('${p.id}','approved')">Duyệt</button>` : ""}</td>
    `;
    tbody.appendChild(tr);
  });
}

async function setProfileStatus(id, status) {
  await sb.from("profiles").update({ status }).eq("id", id);
  await loadProfiles();
}

async function openPasswordModal() {
  const nextPw = prompt("Nhập mật khẩu mới (ít nhất 6 ký tự):");
  if (!nextPw || nextPw.length < 6) return;
  const { error } = await sb.auth.updateUser({ password: nextPw });
  alert(error ? "Lỗi: " + error.message : "Đã đổi mật khẩu thành công.");
}

async function signOut() {
  await sb.auth.signOut();
  location.reload();
}

function setAuthMsg(msg) {
  const el = document.getElementById("authMsg");
  if (el) el.textContent = msg;
}

document.getElementById("regPassword")?.addEventListener("input", checkPasswordMatch);
populateSubtypeSelect();
toggleTask1ImageField();
syncBankSubtypeFilter();
lockEssayCopyPaste();

initClasses();
loadSession();
