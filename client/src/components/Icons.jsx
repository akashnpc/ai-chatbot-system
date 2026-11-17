// Small inline SVG icon set (decorative: always aria-hidden; the parent button carries the label).
const base = { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, focusable: false };
const make = (children) => (props) => <svg {...base} {...props}>{children}</svg>;

export const CopyIcon = make(<><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" /></>);
export const CheckIcon = make(<path d="M5 12.5l4.5 4.5L19 7.5" />);
export const SendIcon = make(<><path d="M12 19V5" /><path d="M5 12l7-7 7 7" /></>);
export const StopIcon = make(<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />);
export const PlusIcon = make(<><path d="M12 5v14" /><path d="M5 12h14" /></>);
export const MenuIcon = make(<><path d="M4 7h16" /><path d="M4 12h16" /><path d="M4 17h16" /></>);
export const TrashIcon = make(<><path d="M4 7h16" /><path d="M10 11v6" /><path d="M14 11v6" /><path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12" /><path d="M9 7V4h6v3" /></>);
export const PencilIcon = make(<><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4z" /><path d="M13.5 6.5l4 4" /></>);
export const SunIcon = make(<><circle cx="12" cy="12" r="4" /><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4" /></>);
export const MoonIcon = make(<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />);
export const ArrowDownIcon = make(<><path d="M12 5v14" /><path d="M5 12l7 7 7-7" /></>);
export const RetryIcon = make(<><path d="M4 12a8 8 0 1 1 2.4 5.7" /><path d="M4 18v-5h5" /></>);
export const FileIcon = make(<><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /></>);
export const CloseIcon = make(<><path d="M6 6l12 12" /><path d="M18 6L6 18" /></>);
export const SparkIcon = make(<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />);
