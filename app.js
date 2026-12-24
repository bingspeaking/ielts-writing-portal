const sb = window.supabase.createClient(
  window.SUPABASE_CONFIG.url,
  window.SUPABASE_CONFIG.anonKey
);

let currentProfile = null;
let assignments = [];
let tabSwitchCount = 0;
let tabAwaySeconds = 0;
let awayStart = null;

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
  const clean = stripVietnamese(username)
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "_");
  return `${clean}@${window.SUPABASE_CONFIG.virtualDomain || "ielts.local"}`;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function previewUsername() {
  const regSel = document.getElementById("regClass");
  const cls = regSel && regSel.value ? regSel.selectedOptions[0]?.textContent || "" : "";
  const name = stripVietnamese(document.getElementById("regFullName")?.value || "");
  const target = document.getElementById("regUsernamePreview");
  if (target) {
    target.textContent = cls && name ? `${cls}_${name}` : "-";
  }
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
    setAuthMsg("Thiếu cấu hình Supabase trong config.js.");
    return;
  }

  const { data, error } = await sb
    .from("classes")
    .select("id,name")
    .order("name");

  if (error) {
    setAuthMsg("Không tải được danh sách lớp: " + error.message);
    return;
  }

  if (regSel) {
    regSel.innerHTML = '<option value="">-- Chọn lớp --</option>';
    (data || []).forEach((c) => regSel.add(new Option(c.name, c.id)));
    regSel.onchange = previewUsername;
  }

  if (multiSel) {
    multiSel.innerHTML = "";
    (data || []).forEach((c) => multiSel.add(new Option(c.name, c.id)));
  }

  if (!data || data.length === 0) {
    setAuthMsg("Chưa có lớp học nào trong cơ sở dữ liệu.");
  }

  previewUsername();
}

async function login() {
  const username = document.getElementById("loginUsername").value.trim();
  const password = document.getElementById("loginPassword").value;
  if (!username || !password) {
    return setAuthMsg("Vui lòng nhập đầy đủ username và mật khẩu.");
  }

  const { error } = await sb.auth.signInWithPassword({
    email: toVirtualEmail(username),
    password
  });
  if (error) return setAuthMsg("Đăng nhập thất bại: " + error.message);
  await loadSession();
}

async function registerStudent() {
  const regSel = document.getElementById("regClass");
  const classId = regSel.value;
  const className = classId ? regSel.selectedOptions[0]?.textContent || "" : "";
  const fullName = document.getElementById("regFullName").value.trim();
  const password = document.getElementById("regPassword").value;

  if (!classId) return setAuthMsg("Vui lòng chọn lớp.");
  if (!fullName || password.length < 6) {
    return setAuthMsg("Nhập đủ họ tên và mật khẩu (ít nhất 6 ký tự).");
  }

  const username = `${className}_${stripVietnamese(fullName)}`;
  const { data, error } = await sb.auth.signUp({
    email: toVirtualEmail(username),
    password
  });
  if (error) return setAuthMsg("Lỗi đăng ký: " + error.message);

  if (data.user) {
    const { error: pErr } = await sb.from("profiles").insert({
      id: data.user.id,
      username,
      display_name: fullName,
      role: "student",
      class_id: classId,
      status: "pending"
    });
    if (pErr) return setAuthMsg("Lỗi tạo hồ sơ: " + pErr.message);
  }

  setAuthMsg(`Đã gửi đăng ký (${username}). Vui lòng chờ Admin duyệt.`);
}

async function loadSession() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return;

  const { data: profile, error } = await sb
    .from("profiles")
    .select("*, classes(name)")
    .eq("id", session.user.id)
    .single();

  if (error || !profile) return setAuthMsg("Không tìm thấy hồ sơ tài khoản.");
  if (profile.role === "student" && profile.status !== "approved") {
    await sb.auth.signOut();
    return setAuthMsg(`Tài khoản đang ở trạng thái: ${profile.status}. Chờ Admin duyệt.`);
  }

  currentProfile = profile;
  document.getElementById("authSection").classList.add("hidden");
  document.getElementById("appSection").classList.remove("hidden");
  document.getElementById("userBar").classList.remove("hidden");
  document.getElementById("displayNameBadge").textContent =
    `${profile.display_name} (${profile.role}${profile.classes?.name ? " - " + profile.classes.name : ""})`;

  const isStaff = ["admin", "moderator"].includes(profile.role);
  document.getElementById("navStaff").classList.toggle("hidden", !isStaff);
  document.getElementById("navAdmin").classList.toggle("hidden", profile.role !== "admin");

  await loadAssignments();
  await loadRecentStats();
  if (profile.role === "admin") await loadProfiles();
}

function switchNav(view) {
  ["writing", "stats", "staff", "admin"].forEach((v) => {
    const cap = v[0].toUpperCase() + v.slice(1);
    document.getElementById("view" + cap)?.classList.toggle("hidden", v !== view);
    document.getElementById("nav" + cap)?.classList.toggle("active", v === view);
  });
}

function updateWordCount() {
  const text = document.getElementById("essayInput").value.trim();
  document.getElementById("wordCount").textContent = text ? text.split(/\s+/).length : 0;
}

document.addEventListener("visibilitychange", () => {
  if (!currentProfile || currentProfile.role !== "student") return;
  if (document.hidden) {
    tabSwitchCount += 1;
    awayStart = Date.now();
  } else if (awayStart) {
    tabAwaySeconds += Math.round((Date.now() - awayStart) / 1000);
    awayStart = null;
  }
  document.getElementById("tabCount").textContent = tabSwitchCount;
  document.getElementById("tabSeconds").textContent = tabAwaySeconds;
});

async function loadAssignments() {
  const { data } = await sb
    .from("assignments")
    .select("*")
    .order("created_at", { ascending: false });
  assignments = data || [];
  const sel = document.getElementById("assignmentSelect");
  sel.innerHTML = "";
  assignments.forEach((a) => {
    sel.add(new Option(`${a.title} (${(a.task_type || "").toUpperCase()})`, a.id));
  });
  if (assignments.length) await loadSelectedAssignment();
}

async function loadSelectedAssignment() {
  const id = document.getElementById("assignmentSelect").value;
  const a = assignments.find((x) => x.id === id);
  if (!a) return;

  document.getElementById("assignTitle").textContent = a.title;
  document.getElementById("assignPrompt").textContent = a.prompt;
  document.getElementById("assignHints").textContent = a.hints || "Không có";
  document.getElementById("assignReq").textContent = a.requirements || "Không có
