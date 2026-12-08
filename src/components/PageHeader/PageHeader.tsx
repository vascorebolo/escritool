import { ChevronLeft } from "lucide-react";
import "./PageHeader.css";

type PageHeaderProps = {
  eyebrow: string;
  title: string;
  description: string;
  onBack: () => void;
};

export default function PageHeader({
  eyebrow,
  title,
  description,
  onBack,
}: PageHeaderProps) {
  return (
    <div className="page-header">
      <button className="back-button" onClick={onBack}>
        <ChevronLeft size={14} /> <span>Back to writing</span>
      </button>
      <span className="eyebrow">{eyebrow}</span>
      <h1>{title}</h1>
      <p>{description}</p>
    </div>
  );
}
