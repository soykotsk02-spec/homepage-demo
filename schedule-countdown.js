"use strict";

(() => {
  const cards = [...document.querySelectorAll("[data-agent-countdown]")];
  if (!cards.length) return;
  const publicPage = cards.some(card => card.dataset.agentCountdown === "public");
  const day = 86_400_000;
  const beijingOffset = 8 * 3_600_000;
  const dateLabel = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", month: "long", day: "numeric", weekday: "short",
  });
  const pad = number => String(number).padStart(2, "0");
  const statusLabels = { draft: "预览 · 尚未保存", saving: "正在保存", pending: "已保存 · 等待电脑同步", error: "已保存 · 电脑同步失败" };
  let plan = null;
  let timer = null;
  let nextCheck = 0;
  let requestNumber = 0;
  let revision = -1;
  let readFailed = false;

  function nextDaily(time, now) {
    const [hour, minute] = time.split(":").map(Number);
    const midnight = Math.floor((now + beijingOffset) / day) * day - beijingOffset;
    const today = midnight + (hour * 60 + minute) * 60_000;
    return today > now ? today : today + day;
  }

  function readPlan(schedule) {
    if (!schedule) return null;
    const { mode, time, status } = schedule;
    if (mode === "off") return { mode, status };
    if (!["daily", "once"].includes(mode) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
    let instant = Date.parse(mode === "once" ? schedule.onceAt : (status === "applied" ? schedule.nextRunTime : null));
    if (mode === "once" && !Number.isFinite(instant)) {
      if (status !== "draft" && status !== "saving") return null;
      instant = nextDaily(time, Date.now());
    }
    return { mode, time, status, instant };
  }

  function render() {
    const now = Date.now();
    let text = "待同步";
    let note = "正在读取发送计划";
    let aria = null;
    if (plan?.mode === "off") {
      const awaitingStop = ["draft", "saving", "pending", "error"].includes(plan.status);
      text = awaitingStop ? (plan.status === "saving" ? "正在关闭" : "停止待确认") : "已关闭";
      note = awaitingStop ? "停止自动发送" : "暂无下次自动运行";
    } else if (plan?.mode === "once" && plan.instant <= now) {
      text = "已到计划时间";
      note = "本次为单次计划，送达情况以发信回执为准";
    } else if (plan) {
      const next = plan.instant > now ? plan.instant : nextDaily(plan.time, now);
      const remaining = Math.ceil((next - now) / 1000);
      const hours = Math.floor(remaining / 3600);
      const minutes = Math.floor((remaining % 3600) / 60);
      const seconds = remaining % 60;
      text = [hours, minutes, seconds].map(pad).join(":");
      note = `下次计划：${dateLabel.format(next)} ${plan.time} · 北京时间`;
      aria = `距计划时刻还有 ${hours} 小时 ${minutes} 分 ${seconds} 秒`;
    }
    if (statusLabels[plan?.status]) note += " · " + statusLabels[plan.status];
    if (readFailed) note = plan ? note + " · 读取更新失败，显示上次计划" : "暂时无法读取发送计划，正在重试";
    for (const card of cards) {
      const value = card.querySelector("[data-countdown-value]");
      const planned = card.querySelector("[data-countdown-next]");
      if (value.textContent !== text) value.textContent = text;
      if (aria) value.setAttribute("aria-label", aria);
      else value.removeAttribute("aria-label");
      if (planned.textContent !== note) planned.textContent = note;
    }
  }

  async function refreshPublic() {
    const request = ++requestNumber;
    nextCheck = Date.now() + 15_000;
    try {
      const response = await fetch("/api/agent?action=public-schedule", {
        cache: "no-store", credentials: "omit", signal: globalThis.AbortSignal?.timeout?.(10_000),
      });
      if (!response.ok) throw new Error("schedule_unavailable");
      const data = await response.json();
      if (request !== requestNumber || (Number.isSafeInteger(data.revision) && data.revision < revision)) return;
      // Older deployments return only the registered plan at the top level.
      const saved = data.requested ?? data;
      const fresh = data.timezone === "Asia/Shanghai" && readPlan({ ...saved,
        status: data.status ?? "applied", nextRunTime: data.nextRunTime });
      if (!fresh) throw new Error("invalid_schedule");
      if (Number.isSafeInteger(data.revision)) revision = data.revision;
      plan = fresh;
      readFailed = false;
    } catch {
      if (request !== requestNumber) return;
      readFailed = true;
    }
    render();
  }

  function tick() {
    if (publicPage && Date.now() >= nextCheck) void refreshPublic();
    render();
  }
  function stop() {
    if (timer !== null) window.clearInterval(timer);
    timer = null;
  }
  function resume() {
    stop();
    if (!document.hidden) {
      nextCheck = 0;
      tick();
      timer = window.setInterval(tick, 1000);
    }
  }

  let channel;
  try {
    if (typeof BroadcastChannel === "function") channel = new BroadcastChannel("agent-schedule-refresh");
  } catch { /* Embedded browsers can disable channels; regular refresh is sufficient. */ }
  if (publicPage) {
    const refreshVisible = () => { if (!document.hidden) void refreshPublic(); };
    if (channel) channel.onmessage = event => { if (event.data === "saved") refreshVisible(); };
    window.addEventListener("focus", refreshVisible);
  } else {
    document.addEventListener("owner-schedule-updated", event => {
      plan = readPlan(event.detail);
      render();
    });
    document.addEventListener("owner-schedule-saved", () => channel?.postMessage("saved"));
  }
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("pagehide", stop);
  window.addEventListener("pageshow", resume);
  resume();
})();
