#!/usr/bin/env bash
# Blocks shell commands that would touch the live app or bypass the checks.
input="$(cat)"
cmd="$(jq -r '.command // empty' <<<"$input")"

deny() {
  jq -n --arg why "$1" '{permission: "deny", user_message: $why, agent_message: ($why + " Use the scratch instance (`yarn scratch` today, `just scratch` in rebuild/) instead.")}'
  exit 0
}

live_data='(Application\\? Support/darksoulseek|(^|[ /"'\''])data/app\.db)'
writers='(^|[;&| ])(sqlite3|rm|mv|cp|truncate|dd|tee|sed -i)( |$)|>'
if [[ "$cmd" =~ $live_data ]] && [[ "$cmd" =~ $writers ]]; then
  deny "This command reads or writes the live app's database or data folder."
fi

if [[ "$cmd" =~ 127\.0\.0\.1:3847|localhost:3847 ]]; then
  deny "Port 3847 is the installed app. Agents never drive it."
fi

# Flags only: quoted text (commit messages) can mention anything.
bare="$(perl -0pe 's/"(?:\\.|[^"\\])*"//gs; s/'\''[^'\'']*'\''//gs' <<<"$cmd")"

if [[ "$bare" =~ git[[:space:]]+commit.*--no-verify ]] || [[ "$bare" =~ git[[:space:]]+commit.*[[:space:]]-n([[:space:]]|$) ]]; then
  deny "Commits must go through the pre-commit checks (no --no-verify)."
fi

if [[ "$bare" =~ git[[:space:]]+push.*(--force|[[:space:]]-f([[:space:]]|$)) ]]; then
  deny "Force-push is not allowed from the agent."
fi

if [[ "$bare" =~ git[[:space:]]+push ]]; then
  jq -n '{permission: "ask", user_message: "The agent wants to push.", agent_message: "Pushing needs the user'\''s approval."}'
  exit 0
fi

echo '{"permission": "allow"}'
exit 0
