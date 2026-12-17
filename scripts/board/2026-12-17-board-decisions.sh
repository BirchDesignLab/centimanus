#!/usr/bin/env bash
# 2026-12-17: the board decisions the developer handed over ("fix them all"), after the audit
# of project 9 the same day. Each step sets a value or is skipped when already done, so a rerun
# is harmless, except the new issue at the end, which is made only if none has its title.
set -euo pipefail

R=BirchDesignLab/oneTool
P=PVT_kwHOEksGhs4BtEmH
STATUS=PVTSSF_lAHOEksGhs4BtEmHzhrPwSY
BACKLOG=1ec6d9e1

item() { gh project item-list 9 --owner BirchDesignLab --limit 200 --format json --jq ".items[] | select(.content.number==$1) | .id"; }

# 1. Slice 1's fix waves were ruled before any real run and nothing is moving on them, so
#    "In progress" (#1) and "Ready" (#2) say more than is true. Back to Backlog, with a note.
for n in 1 2; do
  gh project item-edit --project-id "$P" --id "$(item $n)" --field-id "$STATUS" --single-select-option-id "$BACKLOG" >/dev/null
  echo "#$n: Backlog"
done
NOTE='12-17-26, board audit: back to Backlog. The fix waves (#2, #3, #4) were ruled before any real run and are not started. Before any is built, rank its rows against what real runs hit (the 12-14 runs, the briefs of 12-16 and 12-17); close the rows real use has made moot.'
for n in 1 2 3 4; do
  gh issue view $n -R $R --json comments --jq '.comments[].body' | grep -q 'board audit' || gh issue comment $n -R $R --body "$NOTE" >/dev/null
  echo "#$n: noted"
done

# 2. Area labels for the two parts that had none. The board's Area field also lacks them; its
#    options are added by hand in the project's settings (the API replaces every option, which
#    would clear the Area of every item).
gh label create 'area: conductor' -R $R --color 0e8a16 --description 'conductor/' 2>/dev/null || true
gh label create 'area: records' -R $R --color 0e8a16 --description 'records/' 2>/dev/null || true
gh issue edit 50 -R $R --add-label 'area: conductor' --remove-label 'area: engine' >/dev/null
gh issue edit 50 -R $R --title "Conductor task 6: mardiGras's remaining work as a program" >/dev/null
echo "#50: area: conductor, title names the repo"

# 3. The suggestions from mardiGras's lanes that are not ruled. #54 and #57 are being built (the
#    developer sent them to Codex on 12-17), so they are ruled.
for n in 51 52 53 55 56; do
  gh issue edit $n -R $R --add-label 'needs: decision' >/dev/null
  echo "#$n: needs: decision"
done

# 4. --wait (#55) is a piece of the hold (#14, Slice 6).
id55=$(gh api repos/$R/issues/55 --jq .id)
gh api repos/$R/issues/14/sub_issues --jq '.[].number' | grep -qx 55 || gh api -X POST repos/$R/issues/14/sub_issues -F sub_issue_id="$id55" >/dev/null
echo "#55: sub-issue of #14"

# 5. One issue for what the docs pass (#58) left as placeholders.
T='Docs: fill the placeholders the docs pass left'
if ! gh issue list -R $R --state all --search "\"$T\" in:title" --json title --jq '.[].title' | grep -qxF "$T"; then
  url=$(gh issue create -R $R --title "$T" --label 'type: task' --label 'area: repo' --label 'priority: p2' --body "#58 left \`TODO\` and \`SCREENSHOT\` comments where something is not built or not decided. Search for \`<!-- TODO\` and \`<!-- SCREENSHOT\` across the READMEs and \`docs/\`.

- [ ] Screenshots in \`docs/img/\`: the inbox (night face, from \`npm run demo\`), and each view \`web/README.md\` names
- [ ] A license (the root README says not chosen yet)
- [ ] The name (\`onetool\` is a placeholder)
- [ ] \`docs/engineering.md\`: the remaining sensitive areas, and the figures that need real use (hook latency, a wave against its forecast, what \`continue\` saved)
- [ ] \`docs/README.md\`: the guides, once the pieces are in real use

Done when: no placeholder is left that real work has made fillable.")
  gh project item-add 9 --owner BirchDesignLab --url "$url" >/dev/null
  echo "new: $url"
fi

# 6. Placed on the board like the rest (run by hand after the first pass, which added it bare).
id59=$(item 59)
gh project item-edit --project-id "$P" --id "$id59" --field-id "$STATUS" --single-select-option-id "$BACKLOG" >/dev/null
gh project item-edit --project-id "$P" --id "$id59" --field-id PVTSSF_lAHOEksGhs4BtEmHzhrQA4A --single-select-option-id b01584c8 >/dev/null
gh project item-edit --project-id "$P" --id "$id59" --field-id PVTSSF_lAHOEksGhs4BtEmHzhrQA4o --single-select-option-id 5d05b608 >/dev/null
echo "#59: Backlog P2 Repo"
