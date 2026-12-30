"""Lists mail of the last 14 days that was filed as a receipt and fails the
purchase check.

Read only: the app reads each filed message again and runs the same check the
sorter uses. Prints counts; the list goes to the file you name, which must be
outside any git checkout. Nothing is moved back. Needs the build that has the
check to be live.

    python list-misfiled-receipts.py <output.tsv>
"""

import json
import subprocess
import sys
from pathlib import Path

# The secret is expanded inside the cron container and never shown here.
FETCH = (
    'curl -sS --fail --max-time 300 -H "Authorization: Bearer $CRON_SECRET" '
    "http://web:3000/api/cron/misfiled-receipts"
)
COLUMNS = ("date", "from", "subject", "messageId")


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    output = Path(sys.argv[1]).resolve()
    if any((folder / ".git").exists() for folder in output.parents):
        print("Refused: the list holds private mail details; pick a folder outside git.")
        return 2

    response = subprocess.run(
        ["docker", "exec", "inbox-zero-cron-1", "sh", "-c", FETCH],
        capture_output=True,
        encoding="utf-8",
        check=True,
    )
    result = json.loads(response.stdout)
    lines = ["\t".join(COLUMNS)] + [
        "\t".join(" ".join(str(row.get(column) or "").split()) for column in COLUMNS)
        for row in result["wrong"]
    ]
    output.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(
        f"filed as receipts: {result['filed']}; still found: {result['checked']}; "
        f"probably wrong: {len(result['wrong'])}"
    )
    print(f"list written to {output}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
