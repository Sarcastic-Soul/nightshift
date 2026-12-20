#!/usr/bin/env bash
# Night Shift supervisor: runs the crew unattended for the whole night.
#
# - Keeps the machine awake (systemd-inhibit) while it runs.
# - Starts the crew (`npx tsx src/main.ts` in app/) in its own process group, so one signal reaches
#   the crew and npx/tsx.
# - Restarts it like a service manager: exit 0 or 130/143 (stopped) ends the night; anything else is
#   restarted after 20 s, at most 20 times. A restart resumes the same run (runs/.active-run).
# - Optional pull-the-plug drill: NIGHTSHIFT_PULL_PLUG_AFTER_MINUTES=<n> SIGKILLs the crew's process
#   group once per run after n minutes, then lets the restart policy bring it back.
# - The crew's programs run in process groups of their own, listed in runs/<runId>/children.pids;
#   the drill and every crash restart SIGKILL those too, like a power cut.
# - Logs every line, timestamped in UTC, to stdout and runs/<runId>/supervisor.log.
#
# Usage: bash scripts/night.sh   (or `npm run night:supervised` in app/)
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT_PATH="$SCRIPT_DIR/$(basename "${BASH_SOURCE[0]}")"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
APP_DIR="$REPO_ROOT/app"

readonly RESTART_DELAY_SECONDS=20
readonly MAX_RESTARTS=20
readonly POLL_SECONDS=5
readonly STOP_GRACE_SECONDS=30

RUN_LOG=""
PENDING_LINES=()
CREW_PID=""
CREW_STATUS=0

log() {
  local line
  line="$(date -u +%Y-%m-%dT%H:%M:%SZ) [supervisor] $*"
  printf '%s\n' "$line"
  resolve_run_log
  if [[ -n "$RUN_LOG" ]]; then
    printf '%s\n' "$line" >>"$RUN_LOG"
  else
    PENDING_LINES+=("$line")
  fi
}

# A setting from the environment, else from app/.env (the crew reads the same file).
setting() {
  local name=$1 value
  value="${!name:-}"
  if [[ -z "$value" && -f "$APP_DIR/.env" ]]; then
    value="$(sed -n "s/^[[:space:]]*${name}[[:space:]]*=[[:space:]]*//p" "$APP_DIR/.env" | tail -n 1)"
    value="${value%\"}"
    value="${value#\"}"
    value="${value%\'}"
    value="${value#\'}"
  fi
  printf '%s' "$value"
}

RUNS_DIR="$(setting NIGHTSHIFT_RUNS_DIR)"
RUNS_DIR="${RUNS_DIR:-runs}"
[[ "$RUNS_DIR" == /* ]] || RUNS_DIR="$REPO_ROOT/$RUNS_DIR"

# The run id appears in runs/.active-run once the crew has started; until then lines wait in memory.
resolve_run_log() {
  [[ -n "$RUN_LOG" ]] && return 0
  local active="$RUNS_DIR/.active-run" run_id
  [[ -f "$active" ]] || return 0
  run_id="$(tr -d '[:space:]' <"$active")"
  [[ -n "$run_id" ]] || return 0
  mkdir -p "$RUNS_DIR/$run_id" || return 0
  RUN_LOG="$RUNS_DIR/$run_id/supervisor.log"
  if ((${#PENDING_LINES[@]} > 0)); then
    printf '%s\n' "${PENDING_LINES[@]}" >>"$RUN_LOG"
    PENDING_LINES=()
  fi
}

# Keep the machine awake for the whole night by re-running this script under systemd-inhibit.
if [[ -z "${NIGHTSHIFT_INHIBITED:-}" ]]; then
  if command -v systemd-inhibit >/dev/null 2>&1; then
    export NIGHTSHIFT_INHIBITED=1
    exec systemd-inhibit --what=sleep:idle:handle-lid-switch --who="Night Shift" \
      --why="overnight dependency crew" --mode=block bash "$SCRIPT_PATH" "$@"
  fi
  log "warning: systemd-inhibit not found; the machine may sleep during the shift"
fi

cd "$APP_DIR" || {
  log "cannot enter $APP_DIR"
  exit 1
}

DRILL_MINUTES="$(setting NIGHTSHIFT_PULL_PLUG_AFTER_MINUTES)"
DRILL_AT=0
if [[ -n "$DRILL_MINUTES" ]]; then
  if [[ "$DRILL_MINUTES" =~ ^[0-9]+$ && "$DRILL_MINUTES" -gt 0 ]]; then
    DRILL_AT=$(($(date +%s) + DRILL_MINUTES * 60))
  else
    log "warning: NIGHTSHIFT_PULL_PLUG_AFTER_MINUTES=$DRILL_MINUTES is not a whole number of minutes; no drill"
  fi
fi

crew_alive() {
  [[ -n "$CREW_PID" ]] && kill -0 "$CREW_PID" 2>/dev/null
}

start_crew() {
  # A background job of a non-interactive shell is not a process-group leader, so setsid makes the
  # crew the leader of a new group without forking: its pid is the group id.
  setsid npx tsx src/main.ts &
  CREW_PID=$!
  log "crew started (pid $CREW_PID, process group $CREW_PID)"
}

# SIGKILLs every process group the crew listed in the active run's children.pids (Tirion, npm, git):
# they run in their own groups, so killing the crew's group alone would leave them running.
kill_recorded_children() {
  resolve_run_log
  [[ -n "$RUN_LOG" ]] || return 0
  local file pgid
  file="$(dirname "$RUN_LOG")/children.pids"
  [[ -f "$file" ]] || return 0
  while read -r pgid; do
    [[ "$pgid" =~ ^[0-9]+$ ]] || continue
    if kill -s KILL -- "-$pgid" 2>/dev/null; then
      log "killed process group $pgid the crew left running"
    fi
  done <"$file"
}

drill_marker() {
  [[ -n "$RUN_LOG" ]] && printf '%s' "$(dirname "$RUN_LOG")/plug-drill.done"
}

# Records the drill in the run's own logs too, so the morning report can tell it from a real crash.
record_drill() {
  local message=$1 run_dir at
  [[ -n "$RUN_LOG" ]] || return 0
  run_dir="$(dirname "$RUN_LOG")"
  at="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"
  printf '%s [shift   ] %s\n' "$at" "$message" >>"$run_dir/night.log"
  printf '{"at":"%s","role":"shift","kind":"plug_drill","message":"%s"}\n' "$at" "$message" >>"$run_dir/events.jsonl"
  : >"$(drill_marker)"
}

maybe_pull_plug() {
  ((DRILL_AT > 0 && $(date +%s) >= DRILL_AT)) || return 0
  local marker
  marker="$(drill_marker)"
  if [[ -n "$marker" && -e "$marker" ]]; then
    DRILL_AT=0
    return 0
  fi
  local message="pulling the plug on purpose: SIGKILL to the crew's process group $CREW_PID after $DRILL_MINUTES min"
  log "drill: $message"
  record_drill "$message"
  kill -s KILL -- "-$CREW_PID" 2>/dev/null
  kill_recorded_children
  DRILL_AT=0
}

# Waits for the crew to exit, firing the drill when it is due. Sets CREW_STATUS.
watch_crew() {
  while crew_alive; do
    maybe_pull_plug
    sleep "$POLL_SECONDS" &
    wait $! 2>/dev/null
    resolve_run_log
  done
  wait "$CREW_PID" 2>/dev/null
  CREW_STATUS=$?
}

stop_crew() {
  trap - INT TERM
  log "supervisor asked to stop; sending SIGTERM to the crew"
  if crew_alive; then
    kill -s TERM -- "-$CREW_PID" 2>/dev/null
    local waited=0
    while crew_alive && ((waited < STOP_GRACE_SECONDS)); do
      sleep 1
      waited=$((waited + 1))
    done
    if crew_alive; then
      log "crew still running after ${STOP_GRACE_SECONDS} s; sending SIGKILL"
      kill -s KILL -- "-$CREW_PID" 2>/dev/null
    fi
  fi
  log "supervisor stopped"
  exit 130
}

trap stop_crew INT TERM

log "night shift supervisor starting in $APP_DIR (runs in $RUNS_DIR)"
((DRILL_AT > 0)) && log "pull-the-plug drill armed: the crew is killed once after $DRILL_MINUTES min"

restarts=0
while true; do
  start_crew
  watch_crew
  case "$CREW_STATUS" in
    0)
      log "crew finished the shift (exit 0); supervisor done"
      exit 0
      ;;
    130 | 143)
      # main.ts exits 130 on Ctrl+C/SIGTERM; npx reports the same stop as 143 when the group got SIGTERM.
      log "crew was stopped (exit $CREW_STATUS); supervisor done"
      exit 130
      ;;
  esac
  # A crash leaves the programs the crew started running; take them down before the restart (or giving up).
  kill_recorded_children
  if ((restarts >= MAX_RESTARTS)); then
    log "crew exited with $CREW_STATUS and has already been restarted $MAX_RESTARTS times; giving up"
    exit 1
  fi
  restarts=$((restarts + 1))
  log "crew exited with $CREW_STATUS; restart $restarts of $MAX_RESTARTS in $RESTART_DELAY_SECONDS s (it resumes the same run)"
  sleep "$RESTART_DELAY_SECONDS" &
  wait $! 2>/dev/null
done
