# Draft: stop the pglite repo's CI from deploying pglite.dev

Not a PR. For electric-sql/pglite, against `main` at f3d59c34.

pglite.dev now builds from neon-solutions/pglite.dev, which serves the docs, the HTML examples, the benchmark runners and the PGlite build itself (`public/examples`, `public/benchmark`, `/dist`, synced by `pnpm sync:examples`). The `publish-website-with-demos` job in `.github/workflows/build_and_test.yml` still builds the VitePress docs and deploys everything to the Netlify site behind pglite.dev, so it would overwrite the new site on every push.

The change:

- Remove the "Build docs" step. The docs live in the pglite.dev repo now.
- Remove the "Deploy website to Netlify" step, which is what overwrites pglite.dev. The `NETLIFY_AUTH_TOKEN` and `NETLIFY_SITE_ID` secrets can be deleted afterwards.
- Keep the job, its id and its name, so required status checks don't change. It still builds the demos and uploads them as the `pglite-demos` artifact, with the PR comment linking to it and the artifact-size comment, which reviewers use to try a PR's build.

Later, separately: once pglite.dev's examples page is the reference, `docs/` (VitePress) in the pglite repo can be deleted, with a note in its README pointing at pglite.dev.

```diff
--- a/.github/workflows/build_and_test.yml	2026-12-22 05:45:24
+++ b/.github/workflows/build_and_test.yml	2026-12-22 05:45:34
@@ -406,12 +406,6 @@
             rm -rf /tmp/web/examples/pglite-tools
             cp -r /tmp/pglite-tools /tmp/web/examples/

-      - name: Build docs
-        working-directory: ./docs
-        run: |
-          pnpm run docs:build
-          cp -r ./.vitepress/dist/* /tmp/web/
-
       - name: Upload Demos to Github artifacts
         id: upload-demos
         uses: actions/upload-artifact@v7
@@ -483,18 +477,6 @@
               initdb.wasm: ${{ steps.artifact_size.outputs.size_initdb_wasm }}
               initdb.js: ${{ steps.artifact_size.outputs.size_initdb_js }}
           edit-mode: append
-
-      - name: Deploy website to Netlify
-        uses: nwtgck/actions-netlify@v4.0
-        with:
-          publish-dir: '/tmp/web'
-          production-branch: master
-          github-token: ${{ secrets.GITHUB_TOKEN }}
-          deploy-message: 'Deploy PR${{ github.event.pull_request.id }}: ${{ github.event.pull_request.title }}'
-        env:
-          NETLIFY_AUTH_TOKEN: ${{ secrets.NETLIFY_AUTH_TOKEN }}
-          NETLIFY_SITE_ID: ${{ secrets.NETLIFY_SITE_ID }}
-        timeout-minutes: 1

   changesets-release:
     if: github.event_name == 'push'
```
