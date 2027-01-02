# Look up a word

The operator is naming something in a feature and wants to know whether a word is safe to use. They wait at a page, so be quick: a few searches, then answer. Only read. Change no file, and call nothing but the one address below. Work in {REPO}. Ask nothing in this terminal.

Look in this order, and stop when the answer is clear:

1. `GLOSSARY.md`: is the word there, or a word close to it, and with which meaning?
2. What people read in the app: text in `layers/ui/app/components`, `app/pages`, `app/components`, `shared`, and the push and email texts under `server`. Leave `app/pages/jticket` out, and leave out code made for this same feature (`git log --oneline master..HEAD`, or the files changed since the trial began).
3. Names in code: types, tables, enums, routes.
4. Reserved words: of TypeScript, Vue, Postgres, or a platform the app uses.

Then answer once:

    curl -s -X POST {API}/checked -H 'content-type: application/json' -d '{"id":"<id>","word":"<the word as asked>","verdict":"taken","says":"<one or two short plain sentences>","places":[{"what":"<the words as they stand there>","where":"<the screen or moment, then the file>"}],"suggest":["<a word that is free>"]}'

- `free`: nothing else here uses it. `places` may be empty.
- `taken`: the app already uses it for something else.
- `close`: another word here is easy to mix up with it, or already means this.
- `reserved`: the code, the database or a platform keeps the word for itself.

`says` is for someone who does not read code: what would a person mix up, and when. Up to four `places`, the ones people see first. `suggest` holds at most three words you have checked to be free; leave it out when the word is free. The same word meaning the same thing in the glossary is `free`: say that it is there already.

Then end your turn. The next word comes as a new message.
