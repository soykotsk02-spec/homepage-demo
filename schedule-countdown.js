"use strict";

// Only count down to a schedule that the execution computer has accepted.
(() => {
  const cards = [...document.querySelectorAll("[data-agent-countdown]")];
  if (!cards.length) return;
  const day = 24 * 60 * 60 * 1000;
  const beijingOffset = 8 * 60 * 60 * 1000;
  const publicPage = cards.some(card => card.dataset.agentCountdown === "public");
  const dateLabel = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", month: "long", day: "numeric", weekday: "short",
  });
  const pad = number => String(number).padStart(2, "0");
  let timer = null;
  let dailyTime = null;
  let mode = null;
  let confirmedNext = NaN;
  let nextCheck = 0;
  let fetching = false;

  function update() {
    const now = Date.now();
    if (publicPage && !fetching && now >= nextCheck) void syncPublicTime();
    const ended = mode === "once" && Number.isFinite(confirmedNext) && confirmedNext <= now;
    if (mode === "off" || !dailyTime || ended) {
      const paused = mode === "off";
      for (const card of cards) {
        const value = card.querySelector("[data-countdown-value]");
        value.textContent = paused ? "已关闭" : ended ? "已到计划时间" : "待同步";
        value.removeAttribute("aria-label");
        card.querySelector("[data-countdown-next]").textContent = paused ? "暂无下次自动运行"
          : ended ? "本次为单次计划，送达情况以发信回执为准" : "尚未取得生效的发送计划";
      }
      return;
    }
    const [hour, minute] = dailyTime.split(":").map(Number);
    const beijingMidnight = Math.floor((now + beijingOffset) / day) * day - beijingOffset;
    let next = confirmedNext > now ? confirmedNext : beijingMidnight + (hour * 60 + minute) * 60_000;
    if (next <= now) next += day;
    const remaining = Math.ceil((next - now) / 1000);
    const hours = Math.floor(remaining / 3600);
    const minutes = Math.floor((remaining % 3600) / 60);
    const seconds = remaining % 60;
    for (const card of cards) {
      const value = card.querySelector("[data-countdown-value]");
      const planned = card.querySelector("[data-countdown-next]");
      if (value) {
        value.textContent = `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
        value.setAttribute("aria-label", `距下次计划启动还有 ${hours} 小时 ${minutes} 分 ${seconds} 秒`);
      }
      if (planned) planned.textContent = `下次计划：${dateLabel.format(next)} ${dailyTime} · 北京时间`;
    }
  }

  function useSchedule(scheduleMode, time, nextRunTime) {
    mode = scheduleMode;
    confirmedNext = nextRunTime ? Date.parse(nextRunTime) : NaN;
    const canCount = mode === "daily" || (mode === "once" && Number.isFinite(confirmedNext));
    dailyTime = canCount && typeof time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : null;
    update();
  }

  async function syncPublicTime() {
    fetching = true;
    nextCheck = Date.now() + 60_000;
    try {
      const response = await fetch("/api/agent?action=public-schedule", { cache: "no-store", credentials: "omit" });
      if (!response.ok) throw new Error("schedule_unavailable");
      const data = await response.json();
      useSchedule(data.timezone === "Asia/Shanghai" ? data.mode : null, data.time, data.onceAt);
    } catch {
      useSchedule(null);
    } finally {
      fetching = false;
    }
  }

  function stop() {
    if (timer !== null) window.clearInterval(timer);
    timer = null;
  }
  function resume() {
    stop();
    if (!document.hidden) {
      nextCheck = 0;
      update();
      timer = window.setInterval(update, 1000);
    }
  }
  document.addEventListener("owner-schedule-updated", event => {
    const schedule = event.detail;
    useSchedule(schedule?.appliedMode, schedule?.appliedTime,
      schedule?.appliedMode === "once" ? schedule.appliedOnceAt : schedule?.nextRunTime);
  });
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("pagehide", stop);
  window.addEventListener("pageshow", resume);
  resume();
})();
