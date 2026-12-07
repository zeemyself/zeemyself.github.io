(function (root) {
  "use strict";

  var MAX_TP = 100;
  var SECONDS_PER_TP = 600; // 10 minutes per 1 TP
  var MS_PER_TP = SECONDS_PER_TP * 1000;
  var STORAGE_KEY = "umamusume_tp_timer_v2";
  var THEME_KEY = "umamusume_tp_theme_v1";
  var NTFY_STATE_KEY = "umamusume_tp_ntfy_v1";
  var NTFY_DEFAULT_SERVER = "https://ntfy.sh";
  var NTFY_SEQUENCE_ID = "uma-tp-full";
  var NTFY_TEST_SEQUENCE_ID = "uma-tp-test";
  var NTFY_MIN_DELAY_SEC = 10;
  var THEME_COLORS = {
    light: "#f8f2e8",
    dark: "#161418",
  };

  function createDefaultState() {
    return {
      mode: "capped",
      fullAtMs: null,
      cappedTp: MAX_TP,
    };
  }

  function sanitizeState(raw) {
    if (!raw || typeof raw !== "object") return createDefaultState();
    var mode = raw.mode === "regen" ? "regen" : "capped";
    var fullAtMs = Number.isFinite(raw.fullAtMs) ? raw.fullAtMs : null;
    if (mode === "regen" && fullAtMs === null) {
      mode = "capped";
    }
    return {
      mode: mode,
      fullAtMs: fullAtMs,
      cappedTp: MAX_TP,
    };
  }

  function parseNextTpInput(rawStr) {
    var trimmed = String(rawStr === undefined || rawStr === null ? "" : rawStr).trim();
    if (trimmed === "") {
      return { ok: true, seconds: SECONDS_PER_TP };
    }

    var colonMatch = trimmed.match(/^(\d{1,2}):(\d{1,2})$/);
    if (colonMatch) {
      var mins = Number(colonMatch[1]);
      var secs = Number(colonMatch[2]);
      if (secs >= 60 || mins > 10 || (mins === 10 && secs > 0)) {
        return { ok: false, error: "Enter MM:SS between 0:01 and 10:00" };
      }
      var total = mins * 60 + secs;
      if (total < 1) {
        return { ok: false, error: "Enter MM:SS between 0:01 and 10:00" };
      }
      return { ok: true, seconds: total };
    }

    if (/^\d{1,4}$/.test(trimmed)) {
      var num = Number(trimmed);
      if (trimmed.length >= 3) {
        var dMins = Math.floor(num / 100);
        var dSecs = num % 100;
        var dTotal = dMins * 60 + dSecs;
        if (dSecs >= 60 || dMins > 10 || (dMins === 10 && dSecs > 0) || dTotal < 1) {
          return { ok: false, error: "Enter MM:SS between 0:01 and 10:00" };
        }
        return { ok: true, seconds: dTotal };
      }
      if (num >= 1 && num <= 10) {
        return { ok: true, seconds: num * 60 };
      }
      if (num >= 11 && num <= 59) {
        return { ok: true, seconds: num };
      }
      return { ok: false, error: "Enter MM:SS between 0:01 and 10:00" };
    }

    return { ok: false, error: "Use MM:SS format (e.g. 2:51)" };
  }

  function setTimerFromInputs(tpInput, mmssRaw, nowMs) {
    var tpStr = String(tpInput === undefined || tpInput === null ? "" : tpInput).trim();
    if (tpStr === "") {
      return { ok: false, error: "Enter remaining TP between 0 and 100" };
    }
    var tpNum = Number(tpStr);
    if (!Number.isFinite(tpNum) || tpNum < 0 || tpNum > MAX_TP) {
      return { ok: false, error: "Enter remaining TP between 0 and 100" };
    }

    var tp = Math.floor(tpNum);
    if (tp >= MAX_TP) {
      return {
        ok: true,
        state: {
          mode: "capped",
          fullAtMs: null,
          cappedTp: MAX_TP,
        },
      };
    }

    var parsed = parseNextTpInput(mmssRaw);
    if (!parsed.ok) {
      return parsed;
    }

    var fullAtMs = nowMs + ((MAX_TP - 1 - tp) * SECONDS_PER_TP + parsed.seconds) * 1000;
    return {
      ok: true,
      state: {
        mode: "regen",
        fullAtMs: fullAtMs,
        cappedTp: MAX_TP,
      },
    };
  }

  function deriveState(state, nowMs) {
    var s = sanitizeState(state);
    if (s.mode === "capped" || !Number.isFinite(s.fullAtMs) || nowMs >= s.fullAtMs) {
      return {
        tp: MAX_TP,
        isCapped: true,
        remToFullMs: 0,
        remToFullSec: 0,
        nextPointRemSec: 0,
        subCycleProgress: 1,
        fullAtMs: null,
      };
    }

    var remToFullMs = s.fullAtMs - nowMs;
    var remToFullSec = Math.max(1, Math.ceil(remToFullMs / 1000));
    var missingPoints = Math.min(MAX_TP, Math.max(1, Math.ceil(remToFullSec / SECONDS_PER_TP)));
    var tp = MAX_TP - missingPoints;
    var modSec = remToFullSec % SECONDS_PER_TP;
    var nextPointRemSec = modSec === 0 ? SECONDS_PER_TP : modSec;
    var nextPointRemMs = remToFullMs - (missingPoints - 1) * MS_PER_TP;
    var subCycleProgress = Math.max(0, Math.min(1, 1 - nextPointRemMs / MS_PER_TP));

    return {
      tp: tp,
      isCapped: false,
      remToFullMs: remToFullMs,
      remToFullSec: remToFullSec,
      nextPointRemSec: nextPointRemSec,
      subCycleProgress: subCycleProgress,
      fullAtMs: s.fullAtMs,
    };
  }

  function pad2(n) {
    return String(Math.max(0, Math.floor(n))).padStart(2, "0");
  }

  function formatDurationHMS(totalSec) {
    var s = Math.max(0, Math.floor(totalSec));
    var hrs = Math.floor(s / 3600);
    var mins = Math.floor((s % 3600) / 60);
    var secs = s % 60;
    return pad2(hrs) + ":" + pad2(mins) + ":" + pad2(secs);
  }

  function formatDurationMS(totalSec) {
    var s = Math.max(0, Math.floor(totalSec));
    var mins = Math.floor(s / 60);
    var secs = s % 60;
    return pad2(mins) + ":" + pad2(secs);
  }

  function isSameLocalDay(a, b) {
    return (
      a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate()
    );
  }

  function formatClockEta(etaMs, nowMs) {
    var target = new Date(etaMs);
    var now = new Date(nowMs);
    var hhmm24 = pad2(target.getHours()) + ":" + pad2(target.getMinutes());
    var hour12 = target.getHours() % 12 || 12;
    var ampm = target.getHours() >= 12 ? "PM" : "AM";
    var hhmm12 = hour12 + ":" + pad2(target.getMinutes()) + " " + ampm;
    var dayLabel = isSameLocalDay(target, now) ? "Today" : "Tomorrow";
    return "Full " + dayLabel + " at " + hhmm24 + " (" + hhmm12 + ")";
  }

  function formatClockShort(etaMs, nowMs) {
    var target = new Date(etaMs);
    var now = new Date(nowMs);
    var hhmm24 = pad2(target.getHours()) + ":" + pad2(target.getMinutes());
    var dayLabel = isSameLocalDay(target, now) ? "Today" : "Tomorrow";
    return dayLabel + " at " + hhmm24;
  }

  function sanitizeNtfyConfig(raw) {
    var cfg = raw && typeof raw === "object" ? raw : {};
    var rawTopicVal = cfg.ntfyTopic !== undefined ? cfg.ntfyTopic : cfg.topic;
    var rawTopic = String(rawTopicVal === undefined || rawTopicVal === null ? "" : rawTopicVal).trim();
    var topic = rawTopic && !/[/?#\s]/.test(rawTopic) ? rawTopic : "";
    var rawServerVal = cfg.ntfyServer !== undefined ? cfg.ntfyServer : cfg.server;
    var rawServer = String(
      rawServerVal === undefined || rawServerVal === null ? NTFY_DEFAULT_SERVER : rawServerVal
    ).trim();
    var server = (rawServer || NTFY_DEFAULT_SERVER).replace(/\/+$/, "");
    return {
      topic: topic,
      server: server,
      configured: Boolean(topic),
    };
  }

  function createDefaultNtfyState() {
    return {
      enabled: true,
      scheduledFullAtMs: null,
    };
  }

  function sanitizeNtfyState(raw) {
    if (!raw || typeof raw !== "object") return createDefaultNtfyState();
    return {
      enabled: raw.enabled !== false,
      scheduledFullAtMs: Number.isFinite(raw.scheduledFullAtMs) ? raw.scheduledFullAtMs : null,
    };
  }

  function isPublicHttpsUrl(urlStr) {
    if (!urlStr) return false;
    try {
      var parsed = new URL(urlStr);
      if (parsed.protocol !== "https:") return false;
      var host = parsed.hostname.toLowerCase();
      return host !== "localhost" && host !== "127.0.0.1" && host !== "::1" && host !== "[::1]";
    } catch (_err) {
      return false;
    }
  }

  function buildNtfyMetaHeaders(pageUrl) {
    var headers = {};
    if (isPublicHttpsUrl(pageUrl)) {
      try {
        headers.Click = new URL("./", pageUrl).href;
        headers.Icon = new URL("./icons/icon-192.png", pageUrl).href;
      } catch (_err) {
        // Ignore URL construction failures
      }
    }
    return headers;
  }

  function buildNtfyFullRequest(config, fullAtMs, nowMs, pageUrl) {
    var cfg = sanitizeNtfyConfig(config);
    var url = cfg.server + "/" + encodeURIComponent(cfg.topic);
    var meta = buildNtfyMetaHeaders(pageUrl);
    var headers = {
      Title: "Umamusume TP Full (100/100)",
      "Sequence-ID": NTFY_SEQUENCE_ID,
    };
    if (meta.Click) headers.Click = meta.Click;
    if (meta.Icon) headers.Icon = meta.Icon;

    var body = "Your Toughness Points are fully recovered. Ready to train!";
    var remainingMs = Math.max(0, fullAtMs - nowMs);
    var remainingSec = Math.ceil(remainingMs / 1000);

    if (remainingSec >= NTFY_MIN_DELAY_SEC) {
      var minUnixSec = Math.ceil(nowMs / 1000) + NTFY_MIN_DELAY_SEC;
      var targetUnixSec = Math.max(Math.ceil(fullAtMs / 1000), minUnixSec);
      headers.Delay = String(targetUnixSec);
      return {
        mode: "scheduled",
        delayMs: remainingMs,
        url: url,
        method: "POST",
        headers: headers,
        body: body,
      };
    }

    return {
      mode: "short-delay",
      delayMs: remainingMs,
      url: url,
      method: "POST",
      headers: headers,
      body: body,
    };
  }

  function buildNtfyCancelRequest(config) {
    var cfg = sanitizeNtfyConfig(config);
    return {
      url:
        cfg.server +
        "/" +
        encodeURIComponent(cfg.topic) +
        "/" +
        encodeURIComponent(NTFY_SEQUENCE_ID),
      method: "DELETE",
    };
  }

  function buildNtfyTestRequest(config, pageUrl) {
    var cfg = sanitizeNtfyConfig(config);
    var meta = buildNtfyMetaHeaders(pageUrl);
    var headers = {
      Title: "Umamusume TP Test",
      "Sequence-ID": NTFY_TEST_SEQUENCE_ID,
    };
    if (meta.Click) headers.Click = meta.Click;
    if (meta.Icon) headers.Icon = meta.Icon;

    return {
      url: cfg.server + "/" + encodeURIComponent(cfg.topic),
      method: "POST",
      headers: headers,
      body: "ntfy.sh alerts are working! You'll be notified when TP hits 100/100.",
    };
  }

  var api = {
    MAX_TP: MAX_TP,
    SECONDS_PER_TP: SECONDS_PER_TP,
    STORAGE_KEY: STORAGE_KEY,
    THEME_KEY: THEME_KEY,
    NTFY_STATE_KEY: NTFY_STATE_KEY,
    NTFY_DEFAULT_SERVER: NTFY_DEFAULT_SERVER,
    NTFY_SEQUENCE_ID: NTFY_SEQUENCE_ID,
    NTFY_TEST_SEQUENCE_ID: NTFY_TEST_SEQUENCE_ID,
    NTFY_MIN_DELAY_SEC: NTFY_MIN_DELAY_SEC,
    createDefaultState: createDefaultState,
    sanitizeState: sanitizeState,
    parseNextTpInput: parseNextTpInput,
    setTimerFromInputs: setTimerFromInputs,
    deriveState: deriveState,
    formatDurationHMS: formatDurationHMS,
    formatDurationMS: formatDurationMS,
    formatClockEta: formatClockEta,
    formatClockShort: formatClockShort,
    sanitizeNtfyConfig: sanitizeNtfyConfig,
    createDefaultNtfyState: createDefaultNtfyState,
    sanitizeNtfyState: sanitizeNtfyState,
    isPublicHttpsUrl: isPublicHttpsUrl,
    buildNtfyFullRequest: buildNtfyFullRequest,
    buildNtfyCancelRequest: buildNtfyCancelRequest,
    buildNtfyTestRequest: buildNtfyTestRequest,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  root.UmaTp = api;

  if (typeof document !== "undefined") {
    var initBrowserUi = function () {
      var hasSavedState = false;

      function loadState() {
        try {
          var raw = root.localStorage.getItem(STORAGE_KEY);
          if (!raw) {
            hasSavedState = false;
            return createDefaultState();
          }
          hasSavedState = true;
          return sanitizeState(JSON.parse(raw));
        } catch (_err) {
          hasSavedState = false;
          return createDefaultState();
        }
      }

      function saveState(nextState) {
        try {
          root.localStorage.setItem(STORAGE_KEY, JSON.stringify(nextState));
        } catch (_err) {
          // Ignore storage unavailability
        }
      }

      function loadNtfyState() {
        try {
          var raw = root.localStorage.getItem(NTFY_STATE_KEY);
          if (!raw) return createDefaultNtfyState();
          return sanitizeNtfyState(JSON.parse(raw));
        } catch (_err) {
          return createDefaultNtfyState();
        }
      }

      function saveNtfyState(nextNtfyState) {
        try {
          root.localStorage.setItem(
            NTFY_STATE_KEY,
            JSON.stringify(sanitizeNtfyState(nextNtfyState))
          );
        } catch (_err) {
          // Ignore storage unavailability
        }
      }

      var state = loadState();
      var ntfyConfig = sanitizeNtfyConfig(root.UMA_TP_CONFIG);
      var ntfyState = loadNtfyState();
      var ntfyUiStatus = "idle"; // "idle" | "scheduling" | "canceling" | "error"
      var ntfyErrorText = "";
      var ntfyRequestSeq = 0;
      var inFlightSchedulePromises = [];
      var shortDelayTimerId = null;
      var testInFlight = false;

      var els = {
        themeColorMeta: document.getElementById("theme-color-meta"),
        themeToggleBtn: document.getElementById("theme-toggle-btn"),
        themeToggleLabel: document.getElementById("theme-toggle-label"),
        hudNextTimer: document.getElementById("hud-next-timer"),
        hudTpFraction: document.getElementById("hud-tp-fraction"),
        tpBarTrack: document.getElementById("tp-bar-track"),
        tpBarFill: document.getElementById("tp-bar-fill"),
        subCycleFill: document.getElementById("subcycle-fill"),
        fullCountdown: document.getElementById("full-countdown"),
        fullEta: document.getElementById("full-eta"),
        nextTpHint: document.getElementById("next-tp-hint"),
        form: document.getElementById("stamina-form"),
        tpInput: document.getElementById("tp-input"),
        nextTpInput: document.getElementById("next-tp-input"),
        feedback: document.getElementById("form-feedback"),
        notifyStrip: document.getElementById("notify-strip"),
        notifyStatus: document.getElementById("notify-status"),
        notifyToggleBtn: document.getElementById("notify-toggle-btn"),
        notifyToggleLabel: document.getElementById("notify-toggle-label"),
        notifyTestBtn: document.getElementById("notify-test-btn"),
      };

      function clearShortDelayTimer() {
        if (shortDelayTimerId !== null) {
          root.clearTimeout(shortDelayTimerId);
          shortDelayTimerId = null;
        }
      }

      function trackScheduleRequest(promise) {
        var settled = promise.then(
          function () {},
          function () {}
        );
        inFlightSchedulePromises.push(settled);
        settled.then(function () {
          var idx = inFlightSchedulePromises.indexOf(settled);
          if (idx !== -1) {
            inFlightSchedulePromises.splice(idx, 1);
          }
        });
        return promise;
      }

      function waitForInFlightSchedules() {
        if (inFlightSchedulePromises.length === 0) {
          return Promise.resolve();
        }
        return Promise.all(inFlightSchedulePromises.slice());
      }

      function sendNtfyFetch(req) {
        if (typeof root.fetch !== "function") {
          return Promise.reject(new Error("Fetch API unavailable"));
        }
        var fetchInit = {
          method: req.method,
          mode: "cors",
        };
        if (req.headers) fetchInit.headers = req.headers;
        if (req.body !== undefined) fetchInit.body = req.body;
        return root.fetch(req.url, fetchInit).then(function (response) {
          if (!response.ok && !(req.method === "DELETE" && response.status === 404)) {
            throw new Error("ntfy HTTP " + response.status);
          }
          return response;
        });
      }

      function updateNotifyUi(derived, nowMs) {
        if (!els.notifyStrip || !els.notifyToggleBtn || !els.notifyToggleLabel || !els.notifyStatus) {
          return;
        }

        var configured = ntfyConfig.configured;
        var isOn = configured && ntfyState.enabled;
        var hasError = isOn && ntfyUiStatus === "error";
        var statusText = "Schedules push alert on Start Countdown";
        var toggleLabel = "Off";
        var isDisabled = !configured;

        if (!configured) {
          statusText = "Set UMAMUSUME_NTFY_TOPIC in CI to enable";
          toggleLabel = "Unset";
        } else if (!ntfyState.enabled) {
          toggleLabel = "Off";
          if (ntfyUiStatus === "canceling") {
            statusText = "Canceling scheduled alert...";
          } else {
            statusText = "Paused · toggle on to schedule push alerts";
          }
        } else {
          toggleLabel = "On";
          if (ntfyUiStatus === "scheduling") {
            statusText = "Scheduling push via ntfy.sh...";
          } else if (ntfyUiStatus === "canceling") {
            statusText = "Canceling scheduled alert...";
          } else if (ntfyUiStatus === "error") {
            statusText = ntfyErrorText || "Could not reach ntfy.sh — tap Start to retry";
          } else if (
            derived &&
            !derived.isCapped &&
            Number.isFinite(ntfyState.scheduledFullAtMs) &&
            ntfyState.scheduledFullAtMs > nowMs
          ) {
            statusText = "Scheduled · " + formatClockShort(ntfyState.scheduledFullAtMs, nowMs) + " via ntfy.sh";
          } else if (derived && !derived.isCapped && Number.isFinite(derived.fullAtMs)) {
            statusText = "Press Start Countdown to schedule via ntfy.sh";
          } else {
            statusText = "Ready · schedules push on Start Countdown";
          }
        }

        els.notifyStrip.classList.toggle("is-on", isOn && !hasError);
        els.notifyStrip.classList.toggle("is-error", hasError);
        els.notifyToggleBtn.classList.toggle("is-on", isOn);
        els.notifyToggleBtn.disabled = isDisabled;
        els.notifyToggleBtn.setAttribute("aria-checked", isOn ? "true" : "false");

        if (els.notifyToggleLabel.textContent !== toggleLabel) {
          els.notifyToggleLabel.textContent = toggleLabel;
        }
        if (els.notifyStatus.textContent !== statusText) {
          els.notifyStatus.textContent = statusText;
        }
        if (els.notifyTestBtn) {
          els.notifyTestBtn.hidden = !isOn;
          els.notifyTestBtn.disabled = testInFlight;
        }
      }

      function cancelScheduledNtfyAlert(reasonFeedback) {
        clearShortDelayTimer();
        var mySeq = ++ntfyRequestSeq;
        if (!ntfyConfig.configured) return Promise.resolve(false);
        var hadScheduled =
          Number.isFinite(ntfyState.scheduledFullAtMs) && ntfyState.scheduledFullAtMs > Date.now();
        var hasInFlightSchedule = inFlightSchedulePromises.length > 0;
        if (!hadScheduled && !hasInFlightSchedule) {
          if (ntfyState.scheduledFullAtMs !== null) {
            ntfyState.scheduledFullAtMs = null;
            saveNtfyState(ntfyState);
          }
          ntfyUiStatus = "idle";
          ntfyErrorText = "";
          updateNotifyUi(deriveState(state, Date.now()), Date.now());
          return Promise.resolve(false);
        }

        ntfyUiStatus = "canceling";
        ntfyErrorText = "";
        updateNotifyUi(deriveState(state, Date.now()), Date.now());

        return waitForInFlightSchedules()
          .then(function () {
            if (mySeq !== ntfyRequestSeq) return false;
            return sendNtfyFetch(buildNtfyCancelRequest(ntfyConfig)).then(function () {
              if (mySeq !== ntfyRequestSeq) return false;
              ntfyState.scheduledFullAtMs = null;
              saveNtfyState(ntfyState);
              ntfyUiStatus = "idle";
              ntfyErrorText = "";
              var nowMs = Date.now();
              updateNotifyUi(deriveState(state, nowMs), nowMs);
              if (reasonFeedback) {
                setFeedback(reasonFeedback, false);
              }
              return true;
            });
          })
          .catch(function () {
            if (mySeq !== ntfyRequestSeq) return false;
            ntfyState.scheduledFullAtMs = null;
            saveNtfyState(ntfyState);
            ntfyUiStatus = "idle";
            ntfyErrorText = "";
            var nowMs = Date.now();
            updateNotifyUi(deriveState(state, nowMs), nowMs);
            return false;
          });
      }

      function scheduleNtfyAlert(fullAtMs, nowMs, baseSyncText) {
        clearShortDelayTimer();
        if (!ntfyConfig.configured || !ntfyState.enabled) {
          return Promise.resolve(false);
        }

        var mySeq = ++ntfyRequestSeq;
        var pageUrl = root.location ? root.location.href : "";
        var req = buildNtfyFullRequest(ntfyConfig, fullAtMs, nowMs, pageUrl);

        if (req.mode === "short-delay") {
          var hadServerScheduled =
            (Number.isFinite(ntfyState.scheduledFullAtMs) && ntfyState.scheduledFullAtMs > nowMs) ||
            inFlightSchedulePromises.length > 0;
          var pendingBeforeShort = waitForInFlightSchedules();
          ntfyState.scheduledFullAtMs = fullAtMs;
          saveNtfyState(ntfyState);
          ntfyUiStatus = "idle";
          ntfyErrorText = "";
          updateNotifyUi(deriveState(state, nowMs), nowMs);

          if (hadServerScheduled) {
            pendingBeforeShort
              .then(function () {
                if (mySeq !== ntfyRequestSeq) return;
                return sendNtfyFetch(buildNtfyCancelRequest(ntfyConfig));
              })
              .catch(function () {});
          }

          shortDelayTimerId = root.setTimeout(function () {
            shortDelayTimerId = null;
            if (mySeq !== ntfyRequestSeq || !ntfyState.enabled) return;
            sendNtfyFetch(req)
              .then(function () {
                if (mySeq !== ntfyRequestSeq) return;
                ntfyState.scheduledFullAtMs = null;
                saveNtfyState(ntfyState);
                ntfyUiStatus = "idle";
                ntfyErrorText = "";
                var doneNow = Date.now();
                updateNotifyUi(deriveState(state, doneNow), doneNow);
              })
              .catch(function () {
                if (mySeq !== ntfyRequestSeq) return;
                ntfyUiStatus = "error";
                ntfyErrorText = "Could not reach ntfy.sh — tap Start to retry";
                var errNow = Date.now();
                updateNotifyUi(deriveState(state, errNow), errNow);
              });
          }, req.delayMs);

          if (baseSyncText) {
            setFeedback(baseSyncText + " · ntfy alert queued", false);
          }
          return Promise.resolve(true);
        }

        ntfyUiStatus = "scheduling";
        ntfyErrorText = "";
        updateNotifyUi(deriveState(state, nowMs), nowMs);

        var schedulePromise = waitForInFlightSchedules().then(function () {
          if (mySeq !== ntfyRequestSeq) return null;
          return sendNtfyFetch(req);
        });
        trackScheduleRequest(schedulePromise);

        return schedulePromise
          .then(function (response) {
            if (!response || mySeq !== ntfyRequestSeq) return false;
            ntfyState.scheduledFullAtMs = fullAtMs;
            saveNtfyState(ntfyState);
            ntfyUiStatus = "idle";
            ntfyErrorText = "";
            var doneNow = Date.now();
            updateNotifyUi(deriveState(state, doneNow), doneNow);
            if (baseSyncText) {
              setFeedback(baseSyncText + " · ntfy alert scheduled", false);
            }
            return true;
          })
          .catch(function () {
            if (mySeq !== ntfyRequestSeq) return false;
            ntfyUiStatus = "error";
            ntfyErrorText = "Could not reach ntfy.sh — tap Start to retry";
            var errNow = Date.now();
            updateNotifyUi(deriveState(state, errNow), errNow);
            setFeedback("Synced locally · ntfy scheduling failed", true);
            return false;
          });
      }

      function setFeedback(text, isError) {
        if (!els.feedback) return;
        els.feedback.textContent = text || "";
        els.feedback.classList.toggle("is-error", Boolean(isError));
        els.feedback.classList.toggle("is-ok", Boolean(text) && !isError);
      }

      function updateThemeLabel() {
        var isDark = document.documentElement.dataset.theme === "dark";
        if (els.themeColorMeta) {
          els.themeColorMeta.setAttribute(
            "content",
            isDark ? THEME_COLORS.dark : THEME_COLORS.light
          );
        }
        if (els.themeToggleLabel) {
          els.themeToggleLabel.textContent = isDark ? "Dark" : "Light";
        }
        if (els.themeToggleBtn) {
          els.themeToggleBtn.setAttribute(
            "aria-label",
            isDark ? "Switch to Light theme" : "Switch to Dark theme"
          );
        }
      }

      function populateInputsFromDerived(derived) {
        if (!els.tpInput || !els.nextTpInput) return;
        els.tpInput.value = String(derived.tp);
        els.nextTpInput.value = derived.isCapped ? "00:00" : formatDurationMS(derived.nextPointRemSec);
      }

      function render(nowMs) {
        var derived = deriveState(state, nowMs);

        if (state.mode === "regen" && derived.isCapped) {
          state = createDefaultState();
          saveState(state);
          if (
            shortDelayTimerId === null &&
            Number.isFinite(ntfyState.scheduledFullAtMs) &&
            nowMs >= ntfyState.scheduledFullAtMs
          ) {
            ntfyState.scheduledFullAtMs = null;
            saveNtfyState(ntfyState);
          }
        }

        if (els.hudNextTimer) {
          els.hudNextTimer.textContent = derived.isCapped
            ? "FULL"
            : formatDurationMS(derived.nextPointRemSec);
          els.hudNextTimer.classList.toggle("is-full", derived.isCapped);
        }

        if (els.hudTpFraction) {
          els.hudTpFraction.textContent = derived.tp + "/100";
        }

        if (els.tpBarFill) {
          els.tpBarFill.style.width = Math.max(0, Math.min(100, derived.tp)) + "%";
        }
        if (els.tpBarTrack) {
          els.tpBarTrack.setAttribute("aria-valuenow", String(derived.tp));
        }

        if (els.subCycleFill) {
          els.subCycleFill.style.width = (derived.subCycleProgress * 100).toFixed(2) + "%";
        }

        if (els.fullCountdown) {
          els.fullCountdown.textContent = derived.isCapped
            ? "00:00:00"
            : formatDurationHMS(derived.remToFullSec);
          els.fullCountdown.classList.toggle("is-full", derived.isCapped);
        }

        if (els.fullEta) {
          els.fullEta.textContent = derived.isCapped
            ? "Stamina is full (100/100 TP)"
            : formatClockEta(derived.fullAtMs, nowMs);
        }

        if (els.nextTpHint) {
          els.nextTpHint.textContent = derived.isCapped
            ? "Ready at 100/100 TP"
            : "Next +1 TP (" + (derived.tp + 1) + "/100) in " + formatDurationMS(derived.nextPointRemSec);
        }

        document.title = derived.isCapped
          ? "[100/100 FULL] Umamusume TP"
          : "[" + derived.tp + "/100 · " + formatDurationMS(derived.nextPointRemSec) + "] Umamusume TP";

        updateNotifyUi(derived, nowMs);
      }

      if (els.themeToggleBtn) {
        els.themeToggleBtn.addEventListener("click", function () {
          var next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
          document.documentElement.dataset.theme = next;
          try {
            root.localStorage.setItem(THEME_KEY, next);
          } catch (_err) {}
          updateThemeLabel();
        });
      }
      updateThemeLabel();

      if (els.form) {
        els.form.addEventListener("submit", function (e) {
          e.preventDefault();
          var nowMs = Date.now();
          var result = setTimerFromInputs(
            els.tpInput ? els.tpInput.value : "",
            els.nextTpInput ? els.nextTpInput.value : "",
            nowMs
          );
          if (!result.ok) {
            setFeedback(result.error, true);
            return;
          }

          state = result.state;
          saveState(state);
          var derived = deriveState(state, nowMs);
          populateInputsFromDerived(derived);
          render(nowMs);

          if (derived.isCapped) {
            setFeedback("Set to 100/100 TP (Full)", false);
            cancelScheduledNtfyAlert("Set to 100/100 TP · scheduled ntfy alert canceled");
          } else {
            var syncMsg =
              "Synced · " + derived.tp + "/100, next in " + formatDurationMS(derived.nextPointRemSec);
            setFeedback(syncMsg, false);
            if (ntfyConfig.configured && ntfyState.enabled) {
              scheduleNtfyAlert(state.fullAtMs, nowMs, syncMsg);
            }
          }
        });
      }

      if (els.notifyToggleBtn) {
        els.notifyToggleBtn.addEventListener("click", function () {
          if (!ntfyConfig.configured) return;
          var nowMs = Date.now();
          ntfyState.enabled = !ntfyState.enabled;
          saveNtfyState(ntfyState);
          ntfyUiStatus = "idle";
          ntfyErrorText = "";

          var derived = deriveState(state, nowMs);
          updateNotifyUi(derived, nowMs);

          if (!ntfyState.enabled) {
            setFeedback("ntfy push alerts paused", false);
            cancelScheduledNtfyAlert("ntfy push alerts paused · scheduled alert canceled");
          } else if (!derived.isCapped && Number.isFinite(state.fullAtMs)) {
            setFeedback("Scheduling ntfy alert...", false);
            scheduleNtfyAlert(state.fullAtMs, nowMs, "ntfy alerts enabled");
          } else {
            setFeedback("ntfy push alerts enabled", false);
          }
        });
      }

      if (els.notifyTestBtn) {
        els.notifyTestBtn.addEventListener("click", function () {
          if (!ntfyConfig.configured || !ntfyState.enabled || testInFlight) return;
          testInFlight = true;
          var nowMs = Date.now();
          updateNotifyUi(deriveState(state, nowMs), nowMs);

          var pageUrl = root.location ? root.location.href : "";
          sendNtfyFetch(buildNtfyTestRequest(ntfyConfig, pageUrl))
            .then(function () {
              testInFlight = false;
              var doneNow = Date.now();
              updateNotifyUi(deriveState(state, doneNow), doneNow);
              setFeedback("Test push sent via ntfy.sh", false);
            })
            .catch(function () {
              testInFlight = false;
              var errNow = Date.now();
              updateNotifyUi(deriveState(state, errNow), errNow);
              setFeedback("Could not send test push via ntfy.sh", true);
            });
        });
      }

      [els.tpInput, els.nextTpInput].forEach(function (inp) {
        if (!inp) return;
        inp.addEventListener("input", function () {
          if (els.feedback && els.feedback.classList.contains("is-error")) {
            setFeedback("", false);
          }
        });
      });

      root.addEventListener("storage", function (e) {
        if (e.key === STORAGE_KEY) {
          clearShortDelayTimer();
          ntfyRequestSeq++;
          state = loadState();
          var nowMs = Date.now();
          var derived = deriveState(state, nowMs);
          populateInputsFromDerived(derived);
          render(nowMs);
        } else if (e.key === NTFY_STATE_KEY) {
          clearShortDelayTimer();
          ntfyRequestSeq++;
          ntfyState = loadNtfyState();
          ntfyUiStatus = "idle";
          ntfyErrorText = "";
          var notifyNow = Date.now();
          updateNotifyUi(deriveState(state, notifyNow), notifyNow);
        } else if (e.key === THEME_KEY && e.newValue) {
          document.documentElement.dataset.theme = e.newValue === "dark" ? "dark" : "light";
          updateThemeLabel();
        }
      });

      document.addEventListener("visibilitychange", function () {
        if (!document.hidden) {
          render(Date.now());
        }
      });

      root.addEventListener("pageshow", function () {
        render(Date.now());
      });

      root.addEventListener("focus", function () {
        render(Date.now());
      });

      if (root.navigator && "serviceWorker" in root.navigator) {
        var registerSw = function () {
          root.navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(function () {
            // Ignore registration failures (e.g. file:// or private browsing restrictions)
          });
        };
        if (document.readyState === "complete") {
          registerSw();
        } else {
          root.addEventListener("load", registerSw);
        }
      }

      var startNow = Date.now();
      var initialDerived = deriveState(state, startNow);
      if (hasSavedState) {
        populateInputsFromDerived(initialDerived);
      }
      render(startNow);

      root.setInterval(function () {
        render(Date.now());
      }, 250);
    };

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", initBrowserUi);
    } else {
      initBrowserUi();
    }
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
