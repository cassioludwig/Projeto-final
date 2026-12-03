
O Conecta+ aproxima pessoas que buscam oportunidades profissionais de empresas.

## Funcionalidades

- Cadastro e login com e-mail e senha.
- Perfis para pessoas candidatas e empresas, com edição dos dados.
- Busca de perfis do outro tipo por texto, área e localização.
- Visualização de perfis e envio de mensagens privadas.
- Gerenciamento da conta, com exportação dos dados em JSON e exclusão da conta.
- Proteção das páginas internas, validação CSRF e limite de tentativas em operações sensíveis.
- Recuperação e redefinição de senha por e-mail, quando o envio SMTP estiver configurado.

## Tecnologias

- Node.js 24 e Express.
- SQLite, usando o módulo `node:sqlite` do Node.js.
- HTML, CSS e JavaScript no frontend.
- Docker e Docker Compose para build e execução.

## Executar com Docker

É necessário ter o Docker Desktop instalado e iniciado. No PowerShell, abra a pasta do projeto e execute:

```powershell
docker compose up --build -d
```

Quando o container estiver ativo, acesse [http://localhost:3000](http://localhost:3000). Para conferir o estado:

```powershell
docker compose ps
```

Para acompanhar os logs:

```powershell
docker compose logs -f conecta
```

Para parar a aplicação:

```powershell
docker compose down
```
