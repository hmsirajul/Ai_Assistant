import { initializeApp, getApps } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  setPersistence,
  inMemoryPersistence
} from "firebase/auth";
import firebaseConfig from "../../firebase-applet-config.json";
import { ClassroomCourseSummary } from "../types";

const CLASSROOM_APP_NAME = "classroom-oauth";
const classroomApp =
  getApps().find(app => app.name === CLASSROOM_APP_NAME) ||
  initializeApp(firebaseConfig, CLASSROOM_APP_NAME);
const classroomAuth = getAuth(classroomApp);
void setPersistence(classroomAuth, inMemoryPersistence).catch(() => {});

export const CLASSROOM_SCOPES = [
  "https://www.googleapis.com/auth/classroom.courses.readonly",
  "https://www.googleapis.com/auth/classroom.coursework.me.readonly",
  "https://www.googleapis.com/auth/classroom.announcements.readonly",
  "https://www.googleapis.com/auth/classroom.courseworkmaterials.readonly",
  "https://www.googleapis.com/auth/classroom.rosters.readonly"
];

// Strictly in-memory OAuth access token cache (never written to localStorage/sessionStorage)
let cachedClassroomAccessToken: string | null = null;

export function getClassroomAccessToken(): string | null {
  return cachedClassroomAccessToken;
}

export function setClassroomAccessToken(token: string | null): void {
  cachedClassroomAccessToken = token;
}

export function clearClassroomAccessToken(): void {
  cachedClassroomAccessToken = null;
  void signOut(classroomAuth).catch(() => {});
}

export interface ClassroomOAuthConnectionResult {
  accessToken: string;
  accountEmail: string;
  accountName: string;
}

const CUSTOM_CLASSROOM_CLIENT_ID =
  (import.meta as any).env?.VITE_CLASSROOM_GOOGLE_CLIENT_ID?.trim?.() || "";

let gsiLoadPromise: Promise<void> | null = null;
function loadGoogleIdentityServices(): Promise<void> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Google Sign-In requires a browser environment."));
  }
  if ((window as any).google?.accounts?.oauth2) {
    return Promise.resolve();
  }
  if (!gsiLoadPromise) {
    gsiLoadPromise = new Promise<void>((resolve, reject) => {
      const existing = document.querySelector<HTMLScriptElement>('script[src="https://accounts.google.com/gsi/client"]');
      if (existing) {
        existing.addEventListener("load", () => resolve(), { once: true });
        existing.addEventListener("error", () => reject(new Error("Failed to load Google Sign-In SDK.")), { once: true });
        return;
      }
      const script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("Failed to load Google Sign-In SDK."));
      document.head.appendChild(script);
    });
  }
  return gsiLoadPromise;
}

async function connectViaCustomGisClient(
  clientId: string,
  forceSelectAccount: boolean,
  hintEmail?: string
): Promise<ClassroomOAuthConnectionResult> {
  await loadGoogleIdentityServices();
  const oauth2 = (window as any).google?.accounts?.oauth2;
  if (!oauth2?.initTokenClient) {
    throw new Error("Google Identity Services SDK failed to initialize.");
  }

  const accessToken = await new Promise<string>((resolve, reject) => {
    const tokenClient = oauth2.initTokenClient({
      client_id: clientId,
      scope: [...CLASSROOM_SCOPES, "openid", "email", "profile"].join(" "),
      callback: (resp: any) => {
        if (resp?.error) {
          reject(new Error(resp.error_description || resp.error || "access_denied"));
          return;
        }
        if (!resp?.access_token) {
          reject(new Error("Could not obtain a Google Classroom access token."));
          return;
        }
        resolve(resp.access_token);
      },
      error_callback: (err: any) => {
        reject(new Error(err?.message || err?.type || "Google sign-in popup was closed."));
      }
    });
    tokenClient.requestAccessToken({
      prompt: forceSelectAccount ? "select_account consent" : "consent",
      ...(hintEmail && !forceSelectAccount ? { hint: hintEmail } : {})
    });
  });

  cachedClassroomAccessToken = accessToken;

  let accountEmail = hintEmail || "";
  let accountName = "Google Account";
  try {
    const profileRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (profileRes.ok) {
      const profile = await profileRes.json();
      accountEmail = profile.email || accountEmail;
      accountName = profile.name || accountEmail || accountName;
    }
  } catch {
    // Profile lookup optional
  }

  return { accessToken, accountEmail, accountName };
}

export async function connectGoogleClassroomOAuth(
  forceSelectAccount = false,
  hintEmail?: string
): Promise<ClassroomOAuthConnectionResult> {
  if (CUSTOM_CLASSROOM_CLIENT_ID) {
    return connectViaCustomGisClient(CUSTOM_CLASSROOM_CLIENT_ID, forceSelectAccount, hintEmail);
  }

  const previousToken = cachedClassroomAccessToken;
  if (forceSelectAccount) {
    await signOut(classroomAuth).catch(() => {});
  }

  const provider = new GoogleAuthProvider();
  CLASSROOM_SCOPES.forEach(scope => provider.addScope(scope));
  const customParams: Record<string, string> = {
    prompt: forceSelectAccount ? "select_account consent" : "consent",
    include_granted_scopes: "true"
  };
  if (!forceSelectAccount && hintEmail) {
    customParams.login_hint = hintEmail;
  }
  provider.setCustomParameters(customParams);

  try {
    const result = await signInWithPopup(classroomAuth, provider);

    const credential = GoogleAuthProvider.credentialFromResult(result);
    const accessToken = credential?.accessToken;
    if (!accessToken) {
      throw new Error("Could not obtain a Google Classroom access token. Please allow Classroom permissions and try again.");
    }

    cachedClassroomAccessToken = accessToken;

    const accountEmail =
      result.user.email ||
      result.user.providerData?.find(p => p.providerId === "google.com")?.email ||
      "";
    const accountName =
      result.user.displayName ||
      result.user.providerData?.find(p => p.providerId === "google.com")?.displayName ||
      accountEmail ||
      "Google Account";

    return {
      accessToken,
      accountEmail,
      accountName
    };
  } catch (err) {
    cachedClassroomAccessToken = previousToken;
    throw err;
  }
}

export interface ParsedClassroomAssignment {
  externalId: string;
  courseId: string;
  courseName: string;
  teacherName: string;
  title: string;
  description: string;
  dueDateLabel: string;
  linkUrl?: string;
  attachmentUrl?: string;
  attachmentLabel?: string;
  creationTime: string;
  updateTime: string;
}

export interface ParsedClassroomAnnouncement {
  externalId: string;
  type: "announcement" | "material";
  courseId: string;
  courseName: string;
  teacherName: string;
  title: string;
  summary: string;
  linkUrl?: string;
  creationTime: string;
  updateTime: string;
}

export interface GoogleClassroomSnapshot {
  courses: ClassroomCourseSummary[];
  assignments: ParsedClassroomAssignment[];
  updates: ParsedClassroomAnnouncement[];
}

function formatDueDate(
  dueDate?: { year?: number; month?: number; day?: number },
  dueTime?: { hours?: number; minutes?: number }
): string {
  if (!dueDate?.year || !dueDate?.month || !dueDate?.day) {
    return "No due date";
  }
  const hrs = dueTime?.hours ?? 23;
  const mins = dueTime?.minutes ?? 59;
  // Classroom API dueDate/dueTime are UTC
  const dt = new Date(Date.UTC(dueDate.year, dueDate.month - 1, dueDate.day, hrs, mins));
  if (Number.isNaN(dt.getTime())) {
    return `${dueDate.month}/${dueDate.day}/${dueDate.year}`;
  }
  const datePart = dt.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  if (dueTime?.hours !== undefined) {
    const timePart = dt.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    return `${datePart}, ${timePart}`;
  }
  return datePart;
}

function extractFirstMaterial(materials?: any[]): { url?: string; label?: string } {
  if (!Array.isArray(materials) || materials.length === 0) return {};
  for (const m of materials) {
    if (m?.driveFile?.driveFile?.alternateLink) {
      return {
        url: m.driveFile.driveFile.alternateLink,
        label: m.driveFile.driveFile.title || "Drive attachment"
      };
    }
    if (m?.link?.url) {
      return {
        url: m.link.url,
        label: m.link.title || "Attached link"
      };
    }
    if (m?.youtubeVideo?.alternateLink) {
      return {
        url: m.youtubeVideo.alternateLink,
        label: m.youtubeVideo.title || "YouTube video"
      };
    }
    if (m?.form?.formUrl) {
      return {
        url: m.form.formUrl,
        label: m.form.title || "Google Form"
      };
    }
  }
  return {};
}

async function classroomGet<T>(url: string, accessToken: string): Promise<T> {
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`
    }
  });
  if (res.status === 401) {
    throw new Error("CLASSROOM_TOKEN_EXPIRED");
  }
  if (!res.ok) {
    let detail = `Google Classroom API error (${res.status})`;
    try {
      const errJson = await res.json();
      if (errJson?.error?.message) detail = errJson.error.message;
    } catch {}
    const err = new Error(detail) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return res.json() as Promise<T>;
}

export async function fetchGoogleClassroomSnapshot(
  accessToken: string
): Promise<GoogleClassroomSnapshot> {
  const coursesData = await classroomGet<{ courses?: any[] }>(
    "https://classroom.googleapis.com/v1/courses?courseStates=ACTIVE&pageSize=25",
    accessToken
  );

  const rawCourses = Array.isArray(coursesData.courses) ? coursesData.courses.slice(0, 15) : [];

  const assignments: ParsedClassroomAssignment[] = [];
  const updates: ParsedClassroomAnnouncement[] = [];
  const courses: ClassroomCourseSummary[] = [];

  await Promise.all(
    rawCourses.map(async course => {
      const courseId = String(course.id);
      const courseName = [course.name, course.section].filter(Boolean).join(" · ") || "Classroom Course";

      // 1. Teachers roster
      const teacherMap = new Map<string, string>();
      let primaryTeacher = "Course Teacher";
      try {
        const teachersData = await classroomGet<{ teachers?: any[] }>(
          `https://classroom.googleapis.com/v1/courses/${encodeURIComponent(courseId)}/teachers?pageSize=10`,
          accessToken
        );
        const list = Array.isArray(teachersData.teachers) ? teachersData.teachers : [];
        list.forEach((t, idx) => {
          const fullName = t?.profile?.name?.fullName || t?.profile?.emailAddress;
          if (t?.userId && fullName) {
            teacherMap.set(String(t.userId), fullName);
            if (idx === 0) primaryTeacher = fullName;
          }
        });
      } catch {
        // Gracefully ignore if roster visibility is restricted for a specific course
      }

      courses.push({
        id: courseId,
        name: course.name || "Untitled Course",
        section: course.section || undefined,
        teacherName: primaryTeacher,
        alternateLink: course.alternateLink || undefined
      });

      // 2. CourseWork (Assignments)
      try {
        const cwData = await classroomGet<{ courseWork?: any[] }>(
          `https://classroom.googleapis.com/v1/courses/${encodeURIComponent(courseId)}/courseWork?courseWorkStates=PUBLISHED&orderBy=updateTime%20desc&pageSize=20`,
          accessToken
        );
        const cwList = Array.isArray(cwData.courseWork) ? cwData.courseWork : [];
        for (const work of cwList) {
          const mat = extractFirstMaterial(work.materials);
          const creatorName =
            (work.creatorUserId && teacherMap.get(String(work.creatorUserId))) || primaryTeacher;
          assignments.push({
            externalId: `gc_cw_${courseId}_${work.id}`,
            courseId,
            courseName,
            teacherName: creatorName,
            title: String(work.title || "Untitled Assignment").slice(0, 180),
            description: String(work.description || "").trim().slice(0, 600),
            dueDateLabel: formatDueDate(work.dueDate, work.dueTime),
            linkUrl: work.alternateLink || course.alternateLink,
            attachmentUrl: mat.url,
            attachmentLabel: mat.label,
            creationTime: work.creationTime || new Date().toISOString(),
            updateTime: work.updateTime || work.creationTime || new Date().toISOString()
          });
        }
      } catch (err: any) {
        if (err?.message === "CLASSROOM_TOKEN_EXPIRED") throw err;
      }

      // 3. Announcements
      try {
        const annData = await classroomGet<{ announcements?: any[] }>(
          `https://classroom.googleapis.com/v1/courses/${encodeURIComponent(courseId)}/announcements?announcementStates=PUBLISHED&orderBy=updateTime%20desc&pageSize=15`,
          accessToken
        );
        const annList = Array.isArray(annData.announcements) ? annData.announcements : [];
        for (const ann of annList) {
          const text = String(ann.text || "").trim();
          const creatorName =
            (ann.creatorUserId && teacherMap.get(String(ann.creatorUserId))) || primaryTeacher;
          const summary = text.length > 220 ? `${text.slice(0, 217)}...` : text || "Posted a new classroom announcement.";
          updates.push({
            externalId: `gc_ann_${courseId}_${ann.id}`,
            type: "announcement",
            courseId,
            courseName,
            teacherName: creatorName,
            title: `${course.name || courseName} Announcement`,
            summary,
            linkUrl: ann.alternateLink || course.alternateLink,
            creationTime: ann.creationTime || new Date().toISOString(),
            updateTime: ann.updateTime || ann.creationTime || new Date().toISOString()
          });
        }
      } catch (err: any) {
        if (err?.message === "CLASSROOM_TOKEN_EXPIRED") throw err;
      }

      // 4. CourseWork Materials (Teacher classroom material updates)
      try {
        const matData = await classroomGet<{ courseWorkMaterial?: any[] }>(
          `https://classroom.googleapis.com/v1/courses/${encodeURIComponent(courseId)}/courseWorkMaterials?courseWorkMaterialStates=PUBLISHED&orderBy=updateTime%20desc&pageSize=10`,
          accessToken
        );
        const matList = Array.isArray(matData.courseWorkMaterial) ? matData.courseWorkMaterial : [];
        for (const item of matList) {
          const creatorName =
            (item.creatorUserId && teacherMap.get(String(item.creatorUserId))) || primaryTeacher;
          const desc = String(item.description || "").trim();
          updates.push({
            externalId: `gc_mat_${courseId}_${item.id}`,
            type: "material",
            courseId,
            courseName,
            teacherName: creatorName,
            title: String(item.title || "New Class Material").slice(0, 160),
            summary: desc ? (desc.length > 200 ? `${desc.slice(0, 197)}...` : desc) : `New study material posted in ${course.name || courseName}.`,
            linkUrl: item.alternateLink || course.alternateLink,
            creationTime: item.creationTime || new Date().toISOString(),
            updateTime: item.updateTime || item.creationTime || new Date().toISOString()
          });
        }
      } catch (err: any) {
        if (err?.message === "CLASSROOM_TOKEN_EXPIRED") throw err;
      }
    })
  );

  // Sort courses alphabetically and updates newest first
  courses.sort((a, b) => a.name.localeCompare(b.name));
  updates.sort(
    (a, b) => new Date(b.updateTime).getTime() - new Date(a.updateTime).getTime()
  );

  return {
    courses,
    assignments,
    updates
  };
}

export async function requestBrowserNotificationPermission(): Promise<boolean> {
  if (typeof window === "undefined" || !("Notification" in window)) return false;
  if (Notification.permission === "granted") return true;
  if (Notification.permission === "denied") return false;
  try {
    const perm = await Notification.requestPermission();
    return perm === "granted";
  } catch {
    return false;
  }
}

export function dispatchBrowserNotification(title: string, body: string): void {
  if (typeof window === "undefined" || !("Notification" in window)) return;
  if (Notification.permission !== "granted") return;
  try {
    const notif = new Notification(title, {
      body,
      icon: "/pwa-192x192.png",
      tag: title.slice(0, 60)
    });
    notif.onclick = () => {
      window.focus();
      notif.close();
    };
  } catch {
    // Ignore if browser restricts Notification constructor inside iframe
  }
}

export interface BridgeClassroomSnapshot extends GoogleClassroomSnapshot {
  accountEmail?: string;
  accountName?: string;
}

export async function fetchAppsScriptClassroomSnapshot(
  bridgeUrl: string,
  bridgeSecret?: string
): Promise<BridgeClassroomSnapshot> {
  const res = await fetch("/api/classroom/bridge-sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ bridgeUrl, bridgeSecret })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Classroom bridge sync failed (${res.status}).`);
  }
  return {
    accountEmail: data.accountEmail || "",
    accountName: data.accountName || "",
    courses: Array.isArray(data.courses) ? data.courses : [],
    assignments: Array.isArray(data.assignments) ? data.assignments : [],
    updates: Array.isArray(data.updates) ? data.updates : []
  };
}

export async function fetchIcsClassroomSnapshot(feedUrls: string[]): Promise<GoogleClassroomSnapshot> {
  const res = await fetch("/api/classroom/ics-sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ feedUrls })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Classroom Calendar ICS sync failed (${res.status}).`);
  }
  return {
    courses: Array.isArray(data.courses) ? data.courses : [],
    assignments: Array.isArray(data.assignments) ? data.assignments : [],
    updates: Array.isArray(data.updates) ? data.updates : []
  };
}

export function generateBridgeSecret(): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let out = "dtk_";
  for (let i = 0; i < 16; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

export function buildAppsScriptBridgeCode(bridgeSecret: string): string {
  const safeKey = (bridgeSecret || "").replace(/[^a-zA-Z0-9_-]/g, "");
  return `// DiptiK AI - Personal Google Classroom Bridge (Works for ANY Gmail)
// Setup:
// 1. Open script.google.com under the Gmail account that has your Google Classroom.
// 2. Create a New Project and paste this entire script into Code.gs.
// 3. In the left sidebar next to "Services", click "+", pick "Google Classroom API", click Add.
// 4. Click Deploy -> New deployment -> Select type: Web app
//    - Execute as: Me
//    - Who has access: Anyone
// 5. Authorize permissions, then paste the Web App URL into DiptiK AI.

var BRIDGE_KEY = "${safeKey}";

function doGet(e) {
  var key = (e && e.parameter && e.parameter.key) ? String(e.parameter.key) : "";
  if (BRIDGE_KEY && key !== BRIDGE_KEY) {
    return jsonOut({ error: "Invalid bridge key." });
  }

  var accountEmail = "";
  try { accountEmail = Session.getActiveUser().getEmail() || ""; } catch (err) {}

  var coursesRes = Classroom.Courses.list({ courseStates: ["ACTIVE"], pageSize: 25 });
  var rawCourses = (coursesRes && coursesRes.courses) ? coursesRes.courses.slice(0, 15) : [];
  var courses = [];
  var assignments = [];
  var updates = [];

  for (var i = 0; i < rawCourses.length; i++) {
    var c = rawCourses[i];
    var courseId = String(c.id);
    var courseName = c.name ? (c.section ? c.name + " · " + c.section : c.name) : "Classroom Course";
    var teacherMap = {};
    var primaryTeacher = "Course Teacher";

    try {
      var tRes = Classroom.Courses.Teachers.list(courseId, { pageSize: 10 });
      var teachers = (tRes && tRes.teachers) ? tRes.teachers : [];
      for (var tIdx = 0; tIdx < teachers.length; tIdx++) {
        var t = teachers[tIdx];
        var tName = (t.profile && t.profile.name && t.profile.name.fullName) || (t.profile && t.profile.emailAddress) || "";
        if (t.userId && tName) {
          teacherMap[String(t.userId)] = tName;
          if (tIdx === 0) primaryTeacher = tName;
        }
      }
    } catch (err) {}

    courses.push({
      id: courseId,
      name: c.name || "Untitled Course",
      section: c.section || "",
      teacherName: primaryTeacher,
      alternateLink: c.alternateLink || ""
    });

    try {
      var cwRes = Classroom.Courses.CourseWork.list(courseId, {
        courseWorkStates: ["PUBLISHED"],
        orderBy: "updateTime desc",
        pageSize: 20
      });
      var cwList = (cwRes && cwRes.courseWork) ? cwRes.courseWork : [];
      for (var j = 0; j < cwList.length; j++) {
        var w = cwList[j];
        var mat = firstMaterial(w.materials);
        assignments.push({
          externalId: "gc_cw_" + courseId + "_" + w.id,
          courseId: courseId,
          courseName: courseName,
          teacherName: (w.creatorUserId && teacherMap[String(w.creatorUserId)]) || primaryTeacher,
          title: String(w.title || "Untitled Assignment").slice(0, 180),
          description: String(w.description || "").trim().slice(0, 600),
          dueDateLabel: formatDue(w.dueDate, w.dueTime),
          linkUrl: w.alternateLink || c.alternateLink || "",
          attachmentUrl: mat.url || "",
          attachmentLabel: mat.label || "",
          creationTime: w.creationTime || new Date().toISOString(),
          updateTime: w.updateTime || w.creationTime || new Date().toISOString()
        });
      }
    } catch (err) {}

    try {
      var annRes = Classroom.Courses.Announcements.list(courseId, {
        announcementStates: ["PUBLISHED"],
        orderBy: "updateTime desc",
        pageSize: 15
      });
      var annList = (annRes && annRes.announcements) ? annRes.announcements : [];
      for (var k = 0; k < annList.length; k++) {
        var a = annList[k];
        var text = String(a.text || "").trim();
        updates.push({
          externalId: "gc_ann_" + courseId + "_" + a.id,
          type: "announcement",
          courseId: courseId,
          courseName: courseName,
          teacherName: (a.creatorUserId && teacherMap[String(a.creatorUserId)]) || primaryTeacher,
          title: (c.name || courseName) + " Announcement",
          summary: text.length > 220 ? text.slice(0, 217) + "..." : (text || "Posted a new classroom announcement."),
          linkUrl: a.alternateLink || c.alternateLink || "",
          creationTime: a.creationTime || new Date().toISOString(),
          updateTime: a.updateTime || a.creationTime || new Date().toISOString()
        });
      }
    } catch (err) {}

    try {
      var matRes = Classroom.Courses.CourseWorkMaterials.list(courseId, {
        courseWorkMaterialStates: ["PUBLISHED"],
        orderBy: "updateTime desc",
        pageSize: 10
      });
      var matList = (matRes && matRes.courseWorkMaterial) ? matRes.courseWorkMaterial : [];
      for (var m = 0; m < matList.length; m++) {
        var item = matList[m];
        var desc = String(item.description || "").trim();
        updates.push({
          externalId: "gc_mat_" + courseId + "_" + item.id,
          type: "material",
          courseId: courseId,
          courseName: courseName,
          teacherName: (item.creatorUserId && teacherMap[String(item.creatorUserId)]) || primaryTeacher,
          title: String(item.title || "New Class Material").slice(0, 160),
          summary: desc ? (desc.length > 200 ? desc.slice(0, 197) + "..." : desc) : "New study material posted in " + (c.name || courseName) + ".",
          linkUrl: item.alternateLink || c.alternateLink || "",
          creationTime: item.creationTime || new Date().toISOString(),
          updateTime: item.updateTime || item.creationTime || new Date().toISOString()
        });
      }
    } catch (err) {}
  }

  return jsonOut({
    accountEmail: accountEmail,
    accountName: accountEmail ? accountEmail.split("@")[0] : "Classroom Bridge",
    courses: courses,
    assignments: assignments,
    updates: updates
  });
}

function formatDue(d, t) {
  if (!d || !d.year || !d.month || !d.day) return "No due date";
  var dt = new Date(Date.UTC(d.year, d.month - 1, d.day, (t && t.hours !== undefined) ? t.hours : 23, (t && t.minutes !== undefined) ? t.minutes : 59));
  return Utilities.formatDate(dt, Session.getScriptTimeZone() || "UTC", "MMM d, h:mm a");
}

function firstMaterial(materials) {
  if (!materials || !materials.length) return {};
  for (var i = 0; i < materials.length; i++) {
    var m = materials[i];
    if (m.driveFile && m.driveFile.driveFile && m.driveFile.driveFile.alternateLink) {
      return { url: m.driveFile.driveFile.alternateLink, label: m.driveFile.driveFile.title || "Drive attachment" };
    }
    if (m.link && m.link.url) {
      return { url: m.link.url, label: m.link.title || "Attached link" };
    }
    if (m.youtubeVideo && m.youtubeVideo.alternateLink) {
      return { url: m.youtubeVideo.alternateLink, label: m.youtubeVideo.title || "YouTube video" };
    }
    if (m.form && m.form.formUrl) {
      return { url: m.form.formUrl, label: m.form.title || "Google Form" };
    }
  }
  return {};
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}`;
}

