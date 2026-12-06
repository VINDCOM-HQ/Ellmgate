const ERROR_CODE_HEADER = "x-ellmgate-error-code"
const ENROLLED_DEVICE_REQUIRED = "enrolled_device_required"

export function enrolledDeviceRequired(response: Response): boolean {
  return response.status === 403 && response.headers.get(ERROR_CODE_HEADER)?.trim() === ENROLLED_DEVICE_REQUIRED
}
