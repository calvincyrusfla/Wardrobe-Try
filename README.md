# Wardrobe-Try

A phone-first wardrobe planner. Photograph yourself once and each piece of
clothing once; the app removes the photo backgrounds, tags each item with Claude
and shows your closet as a grid. An outfit builder and AI try-on come in later
phases.

It is plain HTML, CSS and ES modules with no build step:

- `public/`: the app, served at `/`
- `netlify/functions/`: the API
- Netlify Blobs: storage for the wardrobe and photos

## Deploy to Netlify

1. In Netlify, choose **Add new site → Import an existing project** and connect
   this repo. `netlify.toml` already holds the build settings.
2. Under **Site configuration → Environment variables**, set:
   - `EDIT_KEY`: the passcode that protects your photos. Every read and write
     needs it, and without it the API refuses all requests.
   - `ANTHROPIC_API_KEY`: your Claude API key, used for auto-tagging.
3. Deploy again so the functions pick up the variables, then open the site and
   enter the passcode when asked.

## Run the tests

Needs Node 22 or newer.

```bash
npm install
npm test
```
