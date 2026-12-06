export interface HttpErrorPage {
  readonly status: number
  readonly title: string
  readonly message: string
}

export const NOT_FOUND_PAGE: HttpErrorPage = {
  status: 404,
  title: "Page not found",
  message: "The page you are looking for does not exist or has moved.",
}

export function errorPageTitle(page: HttpErrorPage): string {
  return `${page.status} · ${page.title}`
}
