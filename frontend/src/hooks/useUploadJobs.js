import { useEffect, useState } from "react";
import { listUploadJobs, subscribeUploadJobs } from "../lib/uploadJobs.js";

export function useUploadJobs() {
  const [jobs, setJobs] = useState(listUploadJobs);
  useEffect(() => subscribeUploadJobs(setJobs), []);
  return jobs;
}
