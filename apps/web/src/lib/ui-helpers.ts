export const formatDate = (value: string | null | undefined): string => {
  return value === null || value === undefined ? "Never" : new Date(value).toLocaleString();
};

export const riskLevelTone = (risk: string): "red" | "orange" | "yellow" | "green" => {
  if (risk === "critical") return "red";
  if (risk === "high") return "orange";
  if (risk === "medium") return "yellow";
  return "green";
};

export const riskScoreTone = (score: number | null): "green" | "yellow" | "red" | "gray" => {
  if (score === null) return "gray";
  if (score < 30) return "green";
  if (score < 70) return "yellow";
  return "red";
};
