(function (root) {
  "use strict";

  var MAX_TP = 100;
  var SECONDS_PER_TP = 600; // 10 minutes per 1 TP
  var MS_PER_TP = SECONDS_PER_TP * 1000;
  var STORAGE_KEY = "umamusume_tp_timer_v2";
  var THEME_KEY = "umamusume_tp_theme_v1";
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

  var api = {
    MAX_TP: MAX_TP,
    SECONDS_PER_TP: SECONDS_PER_TP,
    STORAGE_KEY: STORAGE_KEY,
    THEME_KEY: THEME_KEY,
    createDefaultState: createDefaultState,
    sanitizeState: sanitizeState,
    parseNextTpInput: parseNextTpInput,
    setTimerFromInputs: setTimerFromInputs,
    deriveState: deriveState,
    formatDurationHMS: formatDurationHMS,
    formatDurationMS: formatDurationMS,
    formatClockEta: formatClockEta,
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

      var state = loadState();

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
      };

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
          } else {
            setFeedback(
              "Synced · " + derived.tp + "/100, next in " + formatDurationMS(derived.nextPointRemSec),
              false
            );
          }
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
          state = loadState();
          var nowMs = Date.now();
          var derived = deriveState(state, nowMs);
          populateInputsFromDerived(derived);
          render(nowMs);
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
