# Mock HR service

A fake HR system that answers like SAP SuccessFactors (OData v2). All data in `data.json` is
made up. LeaveBot calls it to get an employee's country and leave balance.

## Run it

```bash
npm run mock-hr          # port 4000, token from MOCK_HR_TOKEN in .env
```

## Ask it things (in a second terminal)

```bash
T='Authorization: Bearer dev-token-change-me'
B=localhost:4000/odata/v2

# One employee's vacation balance
curl -s -G "$B/EmpTimeAccountBalance" -H "$T" \
  --data-urlencode "\$filter=userId eq 'E1001' and timeAccountType eq 'VACATION'" \
  --data-urlencode '$select=userId,balance'

# One employee's country
curl -s -G "$B/User" -H "$T" --data-urlencode "\$filter=userId eq 'E1001'" \
  --data-urlencode '$select=userId,country'

# Everything: notice "__next" at the end. That is page 1 of several.
curl -s "$B/EmpTimeAccountBalance" -H "$T"
```

`-G` with `--data-urlencode` puts the values in the URL and encodes spaces and quotes for you.

## What it supports

| Option                  | Example                              | Meaning                             |
| ----------------------- | ------------------------------------ | ----------------------------------- |
| `$filter`               | `userId eq 'E1001' and balance gt 5` | Only matching rows                  |
| `$select`               | `userId,balance`                     | Only these fields                   |
| `$top`, `$skip`         | `$top=5&$skip=10`                    | Client-chosen slice                 |
| `__next` (in the reply) | `...?$skiptoken=10`                  | Server paging: fetch it to continue |
| `Authorization` header  | `Bearer <MOCK_HR_TOKEN>`             | Required, except on `/health`       |

Operators: `eq ne gt ge lt le`, joined by `and`. Errors use the OData shape:
`{"error":{"code":"...","message":{"lang":"en-US","value":"..."}}}`.

## Drill switches

Change them while it runs (no restart):

```bash
curl -s -X PUT localhost:4000/__admin/faults -H "$T" -H 'content-type: application/json' \
  -d '{"delayMs": 8000}'                       # every OData reply waits 8 s
#   -d '{"failRate": 0.5, "failStatus": 503}'  # half of the requests fail
#   -d '{"renameBalanceTo": "balanceAmount"}'  # the "balance" field changes name
#   -d '{"pageSize": 2}'                       # tiny pages: tests paging
curl -s localhost:4000/__admin/faults -H "$T"              # see current switches
curl -s -X DELETE localhost:4000/__admin/faults -H "$T"    # reset all
```

Or set them at startup: `MOCK_HR_DELAY_MS`, `MOCK_HR_FAIL_RATE`, `MOCK_HR_FAIL_STATUS`,
`MOCK_HR_RENAME_BALANCE_TO`, `MOCK_HR_PAGE_SIZE`. Every change is logged as a `warn` line,
so a drill can always be found in the mock's logs.
