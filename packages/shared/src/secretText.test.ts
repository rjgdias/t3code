import { describe, expect, it } from "@effect/vitest";

import { looksLikeSecret } from "./secretText.ts";

describe("looksLikeSecret", () => {
  it.each([
    "Use sk-ant-api03-abcdefghijkl para testar",
    "ghp_abcdefghijklmn0p",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2ln",
    "-----BEGIN OPENSSH PRIVATE KEY-----\nabc",
    "postgres://app:hunter2@db.local/app",
    "Senha: correio2024",
    "senha: 123456",
    "**password**: `cavalocorreto`",
    'api_key = "a1b2c3d4e5f6"',
    "DB_PASSWORD=Xk29fkq1",
    "client-secret: 9f8e7d6c5b4a",
    "Senha do banco: Tr0ub4dor&3",
    "Senha do Wi-Fi: cavalocorreto",
    "A senha do banco é Tr0ub4dor&3",
    "A senha é **Tr0ub4dor&3**.",
    "A senha e\u0301 Tr0ub4dor&3",
    "As senhas de produção são: Tr0ub4dor&3",
    "The password is Tr0ub4dor&3",
    "The admin password for staging is 48151623",
    "Use a senha Tr0ub4dor&3 no banco",
    "Chave de API da Acme: a8f3k29dk20fk30dk",
    "Token do deploy: a8f3k29dk20fk30dk",
    "O token de acesso é 5b1e7c2a-93d4-4f0e-8a6b-7c1d2e3f4a5b",
    "Chave secreta: a8f3k29dk20fk30dk",
    "Authorization: Bearer a8f3k29dk20fk30dkxx",
    "curl -H 'authorization: Basic YXBwOmh1bnRlcjI5'",
    "| senha | Tr0ub4dor&3 |",
    "| Usuário | Senha |\n| --- | --- |\n| app | Tr0ub4dor&3 |",
    "senha:\nTr0ub4dor&3",
    "## Senha do banco\r\n\r\n- `Tr0ub4dor&3`\r\n",
    "usuário app, senha admin123",
    "dbPassword: correio2024",
    "accessToken = a8f3k29dk20fk30dk",
    "DB_PASSWORD_PROD=Xk29fkq1",
    "Senha: veja o cofre; token: a8f3k29dk20fk30dk",
  ])("refuses %s", (text) => {
    expect(looksLikeSecret(text)).toBe(true);
  });

  it.each([
    "Corrigido em c0f9a1a803f2b7c6d5e4f3a2b1c0d9e8f7a6b5c4",
    "Projeto 0fce3c4c-bba0-40fd-abad-256e58d34c8b",
    "git@github.com:rjgdias/t3code.git e ssh://git@github.com/rjgdias/t3code",
    "A senha fica no cofre do time, nunca no .env",
    "Token: sempre renovar antes de publicar",
    "API key: ANTHROPIC_API_KEY, lida de process.env",
    "token: `apps/server/src/auth/token2.ts:10`",
    "password=$DB_PASSWORD",
    "A senha é trocada a cada 90 dias e o token é renovado em 24h",
    "A senha do CI fica no cofre: 1Password",
    "The password is SHA256-hashed before it is stored",
    "passwordResetAt: 2024-10-10",
    "maxToken: 128000",
    "Regras de senha: mínimo de 12 caracteres",
    "Limite de token do modelo: claude-opus-4-5-20250101",
    "Authorization: Bearer <token>",
    "| senha | obrigatória |",
    "| Campo | Senha |\n| --- | --- |\n| app | no cofre desde 2024 |",
    "Trocar a senha\n\nVersão v2.1.0-beta publicada ontem",
    "O fluxo de senha está em:\nauth2.ts",
    "npm_config_registry aponta para o espelho",
  ])("leaves %s", (text) => {
    expect(looksLikeSecret(text)).toBe(false);
  });
});
