import { Injectable } from "@nestjs/common";

@Injectable()
export class TestService {
  public getData() {
    return "Hello from Service method";
  }
}
