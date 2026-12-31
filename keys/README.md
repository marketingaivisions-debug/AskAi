# Your API keys

Everything secret is in this folder, and only on your computer:

| File | What is in it | Uploaded to GitHub? |
|---|---|---|
| `api-keys.env` | Your Google Gemini, DeepSeek, Groq and Claude keys | **No** |
| `gohighlevel.json` | Your GoHighLevel tokens, once connected | **No** |
| `api-keys.example.env` | An empty example | Yes |
| `README.md` | This page | Yes |

## Add a key

The easy way: in the app, open Settings, then AI connection, and paste the key. It is checked first and then saved in `api-keys.env`.

By hand: open `api-keys.env`, paste the key after its `=` sign and save. `USE=` chooses the service that replies.

## On another computer

The keys do not come along with the code. Start the app there once and add them again, in one of the two ways above.

## Keep them secret

Never upload, send or post these files. Anyone with a key can use it at your cost. If a key got out, delete it and make a new one:

- Google Gemini: https://aistudio.google.com/api-keys
- DeepSeek: https://platform.deepseek.com/api_keys
- Groq: https://console.groq.com/keys
- Claude: https://platform.claude.com/settings/keys
