# Security

Please report vulnerabilities in private, through [Report a vulnerability](https://github.com/marden-melo/halfsaved/security/advisories/new), and not in a public issue.

Fixes go into the latest version.

halfsaved is a development tool that runs inside your app and reads what goes to and comes from PostgreSQL. It keeps the kind of each statement, the name of its table, error codes, times and places in your code. It never writes down values, rows, passwords, error messages or the text of a query, and it sends nothing anywhere. While a command runs, its notes stay in a temporary folder that only your user can read and that is deleted at the end.
