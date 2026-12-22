export function homePage(sitekey: string): string {
  const sitekeyLiteral = JSON.stringify(sitekey).replace(/</g, "\\u003c");
  return String.raw`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="theme-color" content="#f8f9fa">
    <title>WikiHelper</title>
    <style>
      :root {
        color-scheme: light;
        font-family: "Segoe UI", Arial, sans-serif;
        color: #202122;
        background: #f8f9fa;
        --ink: #202122;
        --muted: #54595d;
        --line: #a2a9b1;
        --surface: #fff;
        --teal: #087c70;
        --teal-dark: #075e57;
        --error: #b32424;
      }

      * { box-sizing: border-box; }

      body {
        min-width: 320px;
        min-height: 100vh;
        margin: 0;
        background: #f8f9fa;
      }

      button, input, select, textarea { font: inherit; }
      button, select { cursor: pointer; }

      .shell {
        width: min(1040px, calc(100% - 40px));
        margin: 0 auto;
      }

      .topbar {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: space-between;
        min-height: 62px;
        border-bottom: 1px solid var(--line);
      }

      .brand {
        display: inline-flex;
        align-items: center;
        color: var(--ink);
        font-size: 16px;
        font-weight: 650;
        text-decoration: none;
      }

      .help summary {
        color: var(--teal-dark);
        font-size: 14px;
        font-weight: 600;
        text-decoration: underline;
        text-underline-offset: 3px;
        cursor: pointer;
      }

      .help summary:focus-visible {
        outline: 2px solid var(--teal-dark);
        outline-offset: 3px;
      }

      .help-panel {
        position: absolute;
        z-index: 1;
        top: calc(100% + 8px);
        right: 0;
        width: min(440px, calc(100vw - 32px));
        padding: 18px;
        border: 1px solid var(--line);
        background: var(--surface);
        box-shadow: 0 4px 16px rgba(32, 33, 34, .14);
      }

      .help-panel h2 {
        margin: 0;
        font-size: 18px;
        font-weight: 600;
      }

      .help-panel p, .help-panel li {
        color: var(--muted);
        font-size: 13px;
        line-height: 1.55;
      }

      .help-panel p { margin: 12px 0 0; }
      .help-panel ul { margin: 10px 0 0; padding-left: 20px; }
      .help-panel li + li { margin-top: 8px; }

      main { padding: 38px 0 60px; }

      .intro {
        max-width: 720px;
        margin-bottom: 30px;
      }

      h1 {
        margin: 0;
        color: var(--ink);
        font-size: clamp(28px, 3vw, 34px);
        font-weight: 600;
        letter-spacing: -.025em;
        line-height: 1.2;
      }

      .tool-choice {
        display: flex;
        align-items: center;
        gap: 12px;
        margin-bottom: 26px;
      }

      .tool-choice label {
        color: var(--muted);
        font-size: 13px;
        font-weight: 600;
      }

      .tool-choice select {
        min-width: 220px;
        min-height: 40px;
        padding: 0 34px 0 10px;
        border: 1px solid var(--line);
        border-radius: 2px;
        background: var(--surface);
        color: var(--ink);
        font: inherit;
      }

      .tool-choice select:focus-visible {
        outline: 2px solid var(--teal-dark);
        outline-offset: 2px;
      }

      .desk {
        max-width: 680px;
      }

      .sheet { min-width: 0; }

      .section-heading {
        margin: 0;
        font-size: 18px;
        font-weight: 600;
      }

      .section-copy {
        margin: 6px 0 22px;
        color: var(--muted);
        font-size: 14px;
        line-height: 1.5;
      }

      .tool-view[hidden] { display: none; }

      .field { margin-top: 18px; }

      .field label, .field legend {
        display: block;
        margin-bottom: 6px;
        color: var(--ink);
        font-size: 14px;
        font-weight: 600;
      }

      .field select, .field input, .field textarea {
        width: 100%;
        border: 1px solid var(--line);
        border-radius: 2px;
        outline: none;
        background: var(--surface);
        color: var(--ink);
        transition: border-color .12s ease, box-shadow .12s ease;
      }

      .field select, .field input { min-height: 44px; padding: 0 11px; }
      .field textarea { min-height: 92px; padding: 10px 11px; resize: vertical; }

      .field select:focus, .field input:focus, .field textarea:focus {
        border-color: var(--teal);
        box-shadow: 0 0 0 2px rgba(8, 124, 112, .18);
      }

      .hint {
        margin: 7px 0 0;
        color: var(--muted);
        font-size: 12px;
        line-height: 1.5;
      }

      .form-bottom {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 12px 16px;
        margin-top: 22px;
      }

      .send {
        display: inline-flex;
        min-height: 40px;
        align-items: center;
        justify-content: center;
        padding: 0 16px;
        border: 1px solid var(--teal-dark);
        border-radius: 2px;
        background: var(--teal);
        color: #fff;
        font-size: 14px;
        font-weight: 600;
        transition: background .12s ease;
      }

      .send:hover:not(:disabled) { background: var(--teal-dark); }
      .send:disabled { cursor: wait; opacity: .7; }

      .send:focus-visible, .brand:focus-visible {
        outline: 2px solid var(--teal-dark);
        outline-offset: 3px;
      }

      .assurance {
        max-width: 300px;
        color: var(--muted);
        font-size: 12px;
        line-height: 1.5;
      }

      .notice {
        display: none;
        margin-top: 20px;
        padding: 11px 13px;
        border-left: 2px solid var(--teal);
        background: #f1f8f6;
        color: var(--ink);
        font-size: 13px;
        line-height: 1.55;
      }

      .notice[data-kind="error"] {
        border-color: var(--error);
        background: #fdf2f2;
        color: #7a1f1f;
      }

      .notice[data-visible="true"] { display: block; }

      @media (max-width: 760px) {
        .shell { width: min(100% - 32px, 600px); }
        main { padding: 30px 0 44px; }
        .intro { margin-bottom: 24px; }
      }

      @media (max-width: 420px) {
        .topbar { min-height: 58px; }
        .tool-choice {
          align-items: stretch;
          flex-direction: column;
          gap: 6px;
        }
        .tool-choice select { width: 100%; }
        .form-bottom { align-items: stretch; }
        .send { width: 100%; }
      }

      @media (prefers-reduced-motion: reduce) {
        *, *::before, *::after {
          scroll-behavior: auto !important;
          transition-duration: .01ms !important;
        }
      }
    </style>
  </head>
  <body>
    <div class="shell">
      <header class="topbar">
        <a class="brand" href="/" aria-label="WikiHelper home">WikiHelper</a>
        <details class="help">
          <summary>How this works</summary>
          <div class="help-panel">
            <h2>What happens when you send a form</h2>
            <p>The admin sees the details and links you submit. Your IP address is not included in the message or shared with the admin. A protected one-way hash is used separately to enforce hourly spam limits.</p>
            <ul>
              <li><strong>Refresh pages:</strong> The admin reviews each request. If accepted, it refreshes page caches only and page content is not changed.</li>
              <li><strong>Messages and complaints:</strong> These go privately to the admin on Telegram. They are not posted on the wiki or used to change pages.</li>
            </ul>
            <p>No name or account is attached automatically. If you include identifying details in your message or links, the admin will see them.</p>
          </div>
        </details>
      </header>

      <main>
        <section class="intro" aria-labelledby="page-title">
          <h1 id="page-title">Wiki tools</h1>
        </section>

        <div class="tool-choice">
          <label for="tool-choice">Choose a tool</label>
          <select id="tool-choice">
            <option value="refresh">Refresh pages</option>
            <option value="message">Message the admin</option>
            <option value="complaint">File a complaint</option>
          </select>
        </div>

        <div class="desk">
          <section class="sheet tool-view" id="refresh-view" aria-labelledby="refresh-title">
            <h2 class="section-heading" id="refresh-title">Refresh pages</h2>
            <p class="section-copy">Ask the admin to refresh a category or template. Requests are reviewed first, so it may take a little while.</p>

            <form id="request-form">
              <div class="field">
                <label for="request-type">What should be refreshed?</label>
                <select id="request-type" name="type" required>
                  <option value="category">Category members</option>
                  <option value="template">Pages using a template</option>
                </select>
              </div>

              <div class="field">
                <label for="target">Category or template name</label>
                <input id="target" name="target" type="text" maxlength="200" required
                  autocomplete="off" placeholder="For example, Characters or Sinner_Infobox">
                <p class="hint">Enter the name without “Category:” or “Template:”.</p>
              </div>

              <div class="field">
                <label for="note">Note <span class="hint">(optional)</span></label>
                <textarea id="note" name="note" maxlength="500"
                  placeholder="What should the admin know?"></textarea>
              </div>

              <div class="field">
                <div id="request-turnstile"></div>
                <p class="hint">Complete the security check before sending.</p>
              </div>

              <div class="form-bottom">
                <button class="send" id="request-button" type="submit">
                  <span id="request-button-label">Send refresh request</span>
                </button>
                <span class="assurance">Your IP is never shown to the admin. A scrambled version is used only to limit spam.</span>
              </div>
              <p class="hint">Limited to a few submissions per hour.</p>
              <div class="notice" id="request-notice" role="status" aria-live="polite"></div>
            </form>
          </section>

          <section class="sheet tool-view" id="message-view" aria-labelledby="message-title" hidden>
            <h2 class="section-heading" id="message-title">Message the admin</h2>
            <p class="section-copy">Have a question or something to report? Send the admin a note. For page refreshes, use the Refresh pages tool.</p>

            <form id="message-form">
              <div class="field">
                <label for="message">Your message</label>
                <textarea id="message" name="message" maxlength="2000" required
                  placeholder="What would you like the admin to know?"></textarea>
                <p class="hint">Up to 2,000 characters. If you’d like a reply, say how to reach you (like your wiki username).</p>
              </div>

              <div class="field">
                <div id="message-turnstile"></div>
                <p class="hint">Complete the security check before sending.</p>
              </div>

              <div class="form-bottom">
                <button class="send" id="message-button" type="submit">
                  <span id="message-button-label">Send message</span>
                </button>
                <span class="assurance">Your IP is never shown to the admin. A scrambled version is used only to limit spam.</span>
              </div>
              <p class="hint">Limited to a few submissions per hour.</p>
              <div class="notice" id="message-notice" role="status" aria-live="polite"></div>
            </form>
          </section>

          <section class="sheet tool-view" id="complaint-view" aria-labelledby="complaint-title" hidden>
            <h2 class="section-heading" id="complaint-title">File a complaint</h2>
            <p class="section-copy">Tell the admin what happened. Add links to the affected wiki pages if you have them.</p>

            <form id="complaint-form">
              <div class="field">
                <label for="complaint-subject">Title</label>
                <input id="complaint-subject" name="title" type="text" maxlength="120" required
                  autocomplete="off" placeholder="A short summary of the issue">
              </div>

              <div class="field">
                <label for="complaint-description">Description</label>
                <textarea id="complaint-description" name="description" maxlength="2000" required
                  placeholder="Describe what happened and what needs attention."></textarea>
              </div>

              <div class="field">
                <label for="complaint-urls">Affected page URLs <span class="hint">(optional)</span></label>
                <textarea id="complaint-urls" name="affectedUrls" maxlength="1500"
                  placeholder="Paste one URL per line"></textarea>
                <p class="hint">Add up to 5 links.</p>
              </div>

              <div class="field">
                <div id="complaint-turnstile"></div>
                <p class="hint">Complete the security check before sending.</p>
              </div>

              <div class="form-bottom">
                <button class="send" id="complaint-button" type="submit">
                  <span id="complaint-button-label">Send complaint</span>
                </button>
                <span class="assurance">Your IP is never shown to the admin. A scrambled version is used only to limit spam.</span>
              </div>
              <p class="hint">Limited to a few submissions per hour.</p>
              <div class="notice" id="complaint-notice" role="status" aria-live="polite"></div>
            </form>
          </section>

        </div>
      </main>
    </div>

    <script>
      const form = document.getElementById("request-form");
      const messageForm = document.getElementById("message-form");
      const complaintForm = document.getElementById("complaint-form");
      const toolChoice = document.getElementById("tool-choice");
      const typeField = document.getElementById("request-type");
      const targetField = document.getElementById("target");
      const noteField = document.getElementById("note");
      const messageField = document.getElementById("message");
      const complaintTitleField = document.getElementById("complaint-subject");
      let requestWidgetId;
      let messageWidgetId;
      let complaintWidgetId;

      function renderMessageWidget() {
        if (messageWidgetId === undefined && window.turnstile) {
          messageWidgetId = window.turnstile.render("#message-turnstile", {
            sitekey: ${sitekeyLiteral},
            action: "admin_message",
          });
        }
      }

      function renderComplaintWidget() {
        if (complaintWidgetId === undefined && window.turnstile) {
          complaintWidgetId = window.turnstile.render("#complaint-turnstile", {
            sitekey: ${sitekeyLiteral},
            action: "file_complaint",
          });
        }
      }

      toolChoice.addEventListener("change", () => {
        const selectedTool = toolChoice.value;
        document.getElementById("refresh-view").hidden = selectedTool !== "refresh";
        document.getElementById("message-view").hidden = selectedTool !== "message";
        document.getElementById("complaint-view").hidden = selectedTool !== "complaint";
        if (selectedTool === "message") renderMessageWidget();
        if (selectedTool === "complaint") renderComplaintWidget();
        const focusTarget =
          selectedTool === "message"
            ? messageField
            : selectedTool === "complaint"
              ? complaintTitleField
              : targetField;
        focusTarget.focus();
      });

      window.onTurnstileLoad = () => {
        requestWidgetId = window.turnstile.render("#request-turnstile", {
          sitekey: ${sitekeyLiteral},
          action: "refresh_request",
        });
        if (toolChoice.value === "message") renderMessageWidget();
        if (toolChoice.value === "complaint") renderComplaintWidget();
      };

      function showNotice(notice, message, kind) {
        notice.textContent = message;
        notice.dataset.kind = kind;
        notice.dataset.visible = "true";
      }

      function turnstileToken(form) {
        const token = new FormData(form).get("cf-turnstile-response");
        return typeof token === "string" ? token : "";
      }

      function resetTurnstile(widgetId) {
        if (widgetId !== undefined && window.turnstile) {
          window.turnstile.reset(widgetId);
        }
      }

      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!form.reportValidity()) return;

        const token = turnstileToken(form);
        if (!token) {
          showNotice(document.getElementById("request-notice"), "Complete the security check before sending.", "error");
          return;
        }

        const button = document.getElementById("request-button");
        const buttonLabel = document.getElementById("request-button-label");
        const notice = document.getElementById("request-notice");
        button.disabled = true;
        buttonLabel.textContent = "Sending…";
        notice.dataset.visible = "false";

        try {
          const response = await fetch("/request", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              type: typeField.value,
              target: targetField.value,
              note: noteField.value,
              turnstileToken: token,
            }),
          });
          const result = await response.json();

          if (!response.ok) {
            showNotice(notice, result.error || "The request could not be sent.", "error");
            return;
          }

          showNotice(
            notice,
            "Request sent! The admin will review it soon.",
            "success",
          );
          form.reset();
          targetField.focus();
        } catch {
          showNotice(notice, "Could not reach WikiHelper. Check your connection and try again.", "error");
        } finally {
          resetTurnstile(requestWidgetId);
          button.disabled = false;
          buttonLabel.textContent = "Send refresh request";
        }
      });

      messageForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!messageForm.reportValidity()) return;

        const token = turnstileToken(messageForm);
        if (!token) {
          showNotice(document.getElementById("message-notice"), "Complete the security check before sending.", "error");
          return;
        }

        const button = document.getElementById("message-button");
        const buttonLabel = document.getElementById("message-button-label");
        const notice = document.getElementById("message-notice");
        button.disabled = true;
        buttonLabel.textContent = "Sending…";
        notice.dataset.visible = "false";

        try {
          const response = await fetch("/message", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ message: messageField.value, turnstileToken: token }),
          });
          const result = await response.json();

          if (!response.ok) {
            showNotice(notice, result.error || "The message could not be sent.", "error");
            return;
          }

          showNotice(notice, "Message sent to the admin on Telegram.", "success");
          messageForm.reset();
          messageField.focus();
        } catch {
          showNotice(notice, "Could not reach WikiHelper. Check your connection and try again.", "error");
        } finally {
          resetTurnstile(messageWidgetId);
          button.disabled = false;
          buttonLabel.textContent = "Send message";
        }
      });

      complaintForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!complaintForm.reportValidity()) return;

        const token = turnstileToken(complaintForm);
        if (!token) {
          showNotice(document.getElementById("complaint-notice"), "Complete the security check before sending.", "error");
          return;
        }

        const button = document.getElementById("complaint-button");
        const buttonLabel = document.getElementById("complaint-button-label");
        const notice = document.getElementById("complaint-notice");
        button.disabled = true;
        buttonLabel.textContent = "Sending…";
        notice.dataset.visible = "false";

        try {
          const response = await fetch("/complaint", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              title: complaintTitleField.value,
              description: document.getElementById("complaint-description").value,
              affectedUrls: document.getElementById("complaint-urls").value,
              turnstileToken: token,
            }),
          });
          const result = await response.json();

          if (!response.ok) {
            showNotice(notice, result.error || "The complaint could not be sent.", "error");
            return;
          }

          showNotice(notice, "Complaint sent to the admin on Telegram.", "success");
          complaintForm.reset();
          complaintTitleField.focus();
        } catch {
          showNotice(notice, "Could not reach WikiHelper. Check your connection and try again.", "error");
        } finally {
          resetTurnstile(complaintWidgetId);
          button.disabled = false;
          buttonLabel.textContent = "Send complaint";
        }
      });
    </script>
    <script
      src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onTurnstileLoad&render=explicit"
      async
      defer
    ></script>
  </body>
  </html>`;
}