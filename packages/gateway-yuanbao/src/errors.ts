import { GatewayConfigurationError, type GatewayConfigurationErrorOptions } from "loopzero-gateway";

/** Configuration error of `loopzero-gateway-yuanbao`. */
export class ConfigurationError extends GatewayConfigurationError {
  override readonly name = "ConfigurationError";
  constructor(opts: GatewayConfigurationErrorOptions) {
    super("gateway-yuanbao", opts);
  }
}
