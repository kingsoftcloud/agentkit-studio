export default String.raw`
.agentkit-onboarding-form-wrap { display: flex; flex: 1 1 auto; flex-direction: column; width: 100%; min-width: 0; min-height: 0; }
.ako-tabs {
  display: flex;
  flex: 0 0 auto;
  gap: 4px;
  width: min(100%, 300px);
  margin: 0 auto 22px;
  padding: 4px;
  border-radius: 12px;
  background: #f4f5f8;
}
.agentkit-onboarding-card .ako-tabs .ako-tab {
  flex: 1 1 0;
  min-width: 0;
  height: 32px;
  padding: 0 10px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: #566073;
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  white-space: nowrap;
  cursor: pointer;
}
.agentkit-onboarding-card .ako-tabs .ako-tab[aria-selected="true"] {
  background: #fff;
  color: #5370ff;
  font-weight: 600;
  box-shadow: 0 1px 3px rgb(20 28 48 / .1);
}
.agentkit-onboarding-card .ako-tabs .ako-tab:hover { background: rgb(255 255 255 / .55) !important; color: #364054; }
.agentkit-onboarding-card .ako-tabs .ako-tab[aria-selected="true"]:hover { background: #fff !important; color: #5370ff; }
.ako-form { display: flex; flex: 1 1 auto; min-width: 0; min-height: 0; flex-direction: column; margin: 0; }
.ako-panel { display: flex; flex: 1 1 auto; min-width: 0; min-height: 0; flex-direction: column; gap: 24px; overflow-y: auto; overflow-x: hidden; margin: -2px -4px -4px; padding: 2px 4px 4px; overscroll-behavior: contain; scroll-padding-block: 8px; scrollbar-width: thin; scrollbar-color: #cdd3df transparent; }
.ako-panel::-webkit-scrollbar { width: 6px; }
.ako-panel::-webkit-scrollbar-thumb { border-radius: 999px; background: #cdd3df; }
.ako-panel::-webkit-scrollbar-track { background: transparent; }
.ako-field { display: flex; flex: 0 0 auto; min-width: 0; flex-direction: column; gap: 6px; }
.ako-label { display: block; color: #2c3444; font-size: 13px; font-weight: 500; line-height: 20px; }
.ako-input, .ako-select {
  box-sizing: border-box;
  width: 100%;
  height: 40px;
  min-width: 0;
  padding: 0 13px;
  border: 1px solid #e5e8ee;
  border-radius: 8px;
  background: #fff;
  color: #161b26;
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  outline: none;
  transition: border-color .15s ease, box-shadow .15s ease;
}
.ako-select {
  appearance: none;
  padding-right: 34px;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath d='m2.5 4.5 3.5 3.5 3.5-3.5' fill='none' stroke='%23868a9c' stroke-width='1.3' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 12px center;
}
.ako-input::placeholder { color: #a4abb7; opacity: 1; }
.ako-select:has(option[value=""]:checked) { color: #a4abb7; }
.ako-input:hover, .ako-select:hover { border-color: #cfd5e2; }
.ako-input:focus, .ako-select:focus { border-color: #7d95ff; box-shadow: 0 0 0 3px rgb(83 112 255 / .14); }
.agentkit-onboarding-card .ako-input:focus-visible, .agentkit-onboarding-card .ako-select:focus-visible { outline: none; }
.ako-input:disabled, .ako-select:disabled { opacity: .65; cursor: not-allowed; }
.ako-key-row { display: flex; min-width: 0; align-items: flex-start; gap: 8px; }
.ako-key-row .studio-secret-input { flex: 1 1 auto; min-width: 0; }
.ako-key-row .ako-fetch-button { flex: 0 0 auto; }
.ako-helper { margin: 1px 0 0; color: #7c8597; font-size: 12px; line-height: 20px; }
.ako-helper .studio-external-link {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  min-height: 0;
  margin: 0;
  padding: 0;
  color: #5370ff;
  font-size: 12px;
  line-height: 20px;
  vertical-align: top;
  white-space: nowrap;
}
.ako-helper .studio-external-link:hover { color: #3f5cf2; text-decoration: underline; }
.ako-note { margin: 0; color: #7c8597; font-size: 12px; line-height: 18px; }
.ako-model-item { display: flex; min-width: 0; flex-direction: column; gap: 6px; }
.ako-model-row { display: flex; min-width: 0; align-items: center; gap: 6px; }
.ako-model-row .ako-input { flex: 1 1 auto; }
.ako-remove { flex: 0 0 32px; display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 40px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: #868a9c; cursor: pointer; }
.ako-remove .kpc-font { display: block; font-size: 17px; line-height: 1; }
.ako-remove:hover { background: #f5f6fa; color: #868a9c; }
.ako-add-model { align-self: flex-start; margin: 0; padding: 2px 0; border: 0; border-radius: 4px; background: transparent; color: #5370ff; font: inherit; font-size: 13px; line-height: 20px; cursor: pointer; }
.ako-add-model:hover { color: #3f5cf2; text-decoration: underline; text-underline-offset: 2px; }
.ako-field-error { margin: 0; color: #e5484d; font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
.ako-input[aria-invalid="true"], .ako-select[aria-invalid="true"] { border-color: #e5484d; }
.ako-input[aria-invalid="true"]:hover, .ako-select[aria-invalid="true"]:hover { border-color: #e5484d; }
.ako-input[aria-invalid="true"]:focus, .ako-select[aria-invalid="true"]:focus { border-color: #e5484d; box-shadow: 0 0 0 3px rgb(229 72 77 / .14); }
.ako-error { margin: 10px 0 0; padding: 0 2px; border: 0; background: transparent; color: #e5484d; font-size: 12px; line-height: 19px; overflow-wrap: anywhere; }
.ako-footer { display: flex; flex: 0 0 auto; align-items: center; gap: 8px; margin-top: clamp(16px, 2.6vh, 25px); }
.agentkit-onboarding-card .ako-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 40px;
  padding: 0 16px;
  border: 1px solid transparent;
  border-radius: 8px;
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color .15s ease, border-color .15s ease, color .15s ease;
}
.agentkit-onboarding-card .ako-btn:focus-visible { outline: 2px solid #5370ff; outline-offset: 3px; }
.agentkit-onboarding-card .ako-btn:disabled { opacity: .55; cursor: not-allowed; }
.agentkit-onboarding-card .ako-btn-secondary { border-color: #e5e8ee; background: #fff; color: #4d586b; }
.agentkit-onboarding-card .ako-btn-outline { border-color: #e5e8ee; background: #fff; color: #364054; }
.agentkit-onboarding-card .ako-btn-primary { flex: 1 1 0; min-width: 150px; border-color: #5370ff; background: #5370ff; color: #fff; }
.agentkit-onboarding-card .ako-btn-primary:hover { background: var(--dsw-alias-button-primary-hover, #4664f5) !important; color: #fff !important; }
@media (prefers-reduced-motion: reduce) {
  .ako-input, .ako-select, .agentkit-onboarding-card .ako-btn { transition: none; }
}
`;
