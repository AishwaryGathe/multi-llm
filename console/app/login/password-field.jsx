"use client";

import { useState } from "react";

export default function PasswordField({ invalid }) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="login-field">
      <label htmlFor="login-password">Password</label>
      <div className="login-password">
        <input id="login-password" name="password" type={visible ? "text" : "password"}
          autoComplete="current-password" required maxLength={512}
          aria-invalid={invalid || undefined} aria-describedby={invalid ? "login-notice" : undefined} />
        <button type="button" aria-controls="login-password" onClick={() => setVisible(!visible)}>
          {visible ? "Hide" : "Show"}
        </button>
      </div>
    </div>
  );
}
