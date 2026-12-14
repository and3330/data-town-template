// 3D 小鎮：每個部門一棟樓（高度＝卡片數，亮度＝最近 7 天多忙），加上幾棟功能大樓。
// 沒登入也看得到部門樓（只有數字）；功能大樓要登入，而且依身分（owner／staff）開放。
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { supabase } from "./supabase.js";
import { openPanel, closePanel } from "./panels.js";

const FEATURES = [
  { key: "boss",     name: "市政廳｜老闆待辦",   color: 0xffb454, need: "owner" },
  { key: "calendar", name: "廣播站｜發文月曆",   color: 0x6cc3ff, need: "member" },
  { key: "replies",  name: "郵局｜審批中心",     color: 0xc792ea, need: "owner" },
  { key: "metrics",  name: "觀測台｜社群數據",   color: 0x5fd39a, need: "member" },
  { key: "expenses", name: "銀行｜AI 支出",      color: 0xf78c6c, need: "owner" },
  { key: "reports",  name: "布告欄｜回報牆",     color: 0xffe082, need: "owner" },
  { key: "kb",       name: "中央知識庫大樓",     color: 0x82aaff, need: "any" },
];

const el = document.getElementById("town");
const tip = document.getElementById("tip");
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0f1420);
scene.fog = new THREE.Fog(0x0f1420, 60, 160);
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.1, 500);
camera.position.set(38, 34, 46);
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
el.appendChild(renderer.domElement);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.45;
scene.add(new THREE.HemisphereLight(0xcfe3ff, 0x1a2030, 1.1));
const sun = new THREE.DirectionalLight(0xffffff, 1.2);
sun.position.set(30, 60, 20);
scene.add(sun);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(220, 220), new THREE.MeshStandardMaterial({ color: 0x1b2333 }));
ground.rotation.x = -Math.PI / 2;
scene.add(ground);
scene.add(new THREE.GridHelper(220, 44, 0x2a3346, 0x222a3b));

const clickable = [];
function building({ x, z, h, color, label, data, glow = 0 }) {
  const mat = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.08 + Math.min(glow, 20) * 0.04, roughness: 0.6 });
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(6, h, 6), mat);
  mesh.position.set(x, h / 2, z);
  mesh.userData = { label, ...data };
  scene.add(mesh);
  clickable.push(mesh);
  return mesh;
}

let me = { role: null };
async function loadStats() {
  try {
    const r = await fetch("/api/stats");
    if (!r.ok) throw new Error();
    return await r.json();
  } catch { return { departments: [], total_cards: 0, tasks_7d: 0 }; }
}

async function build() {
  const stats = await loadStats();
  stats.departments.forEach((d, i) => {
    const angle = (i / Math.max(stats.departments.length, 1)) * Math.PI * 2;
    building({ x: Math.cos(angle) * 30, z: Math.sin(angle) * 30, h: 2 + Math.sqrt(d.cards) * 3, color: 0x4a6fa5,
      label: `${d.name_zh}｜${d.cards} 張卡｜7 天內 ${d.busy_7d} 次更新`, glow: d.busy_7d, data: { kind: "dept", code: d.code } });
  });
  FEATURES.forEach((f, i) => {
    const x = (i - (FEATURES.length - 1) / 2) * 9;
    const h = f.key === "kb" ? 16 : 7;
    building({ x, z: f.key === "kb" ? 0 : 10, h, color: f.color, label: f.name, data: { kind: "feature", ...f } });
  });
}

const ray = new THREE.Raycaster();
const mouse = new THREE.Vector2();
function pick(ev) {
  mouse.set((ev.clientX / innerWidth) * 2 - 1, -(ev.clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(mouse, camera);
  return ray.intersectObjects(clickable)[0]?.object;
}
renderer.domElement.addEventListener("pointermove", (ev) => {
  const o = pick(ev);
  tip.style.display = o ? "block" : "none";
  if (o) { tip.textContent = o.userData.label; tip.style.left = ev.clientX + 12 + "px"; tip.style.top = ev.clientY + 12 + "px"; }
});
renderer.domElement.addEventListener("click", (ev) => {
  const o = pick(ev);
  if (!o) return closePanel();
  const d = o.userData;
  if (d.kind === "dept") return openPanel("dept", me, d);
  if (d.key === "kb") { location.href = "/kb-admin.html"; return; }
  if (!me.role) return openPanel("login", me);
  if (d.need === "owner" && me.role !== "owner") return openPanel("denied", me, d);
  openPanel(d.key, me);
});

async function refreshMe() {
  const { data } = await supabase.auth.getSession();
  const who = document.getElementById("who");
  document.getElementById("login").hidden = !!data.session;
  document.getElementById("logout").hidden = !data.session;
  if (!data.session) { me = { role: null }; who.textContent = "訪客（只看得到部門數字）"; return; }
  const { data: m } = await supabase.rpc("town_me");
  me = m ?? { role: null };
  who.textContent = `${data.session.user.email}｜${me.role === "owner" ? "老闆" : me.role === "staff" ? "員工" : "不在名單（請老闆把你加進 dashboard_allowlist）"}` +
    (me.role === "owner" ? `｜待決定 ${me.pending_decisions}、待審回覆 ${me.pending_replies}` : "");
}
document.getElementById("login").onclick = () => openPanel("login", me);
document.getElementById("logout").onclick = async () => { await supabase.auth.signOut(); closePanel(); refreshMe(); };
supabase.auth.onAuthStateChange(() => refreshMe());

addEventListener("resize", () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });
renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });
build();
refreshMe();
