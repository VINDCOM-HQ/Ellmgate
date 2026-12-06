import { fetchRepoStats } from "@/lib/github-repo"
import { REPO_SLUG } from "@/data/nav-items"

export const repoStats = await fetchRepoStats(REPO_SLUG)
