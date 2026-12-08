import type { ReactNode } from "react";
import "./SettingRow.css";

type SettingRowProps = {
  label: string;
  hint: string;
  children: ReactNode;
};

export default function SettingRow({ label, hint, children }: SettingRowProps) {
  return (
    <div className="setting-row">
      <div>
        <strong>{label}</strong>
        <span>{hint}</span>
      </div>
      {children}
    </div>
  );
}
