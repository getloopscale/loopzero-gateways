import { GatewayConfigurationError, type GatewayConfigurationErrorOptions } from "loopzero-gateway";

/** Configuration error of `loopzero-gateway-qq`. */
export class ConfigurationError extends GatewayConfigurationError {
  override readonly name = "ConfigurationError";
  constructor(opts: GatewayConfigurationErrorOptions) {
    super("gateway-qq", opts);
  }
}
