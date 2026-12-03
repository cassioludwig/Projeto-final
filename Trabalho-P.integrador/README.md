# Conecta+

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

Os dados do SQLite e a chave das sessões ficam no volume Docker `dados` e são preservados ao parar os containers com `docker compose down`. Remover esse volume também apaga os dados persistidos.

## Recuperação de senha por e-mail

O envio de e-mails é opcional. Sem configuração SMTP, a recuperação de senha informa que o serviço não está configurado. Para habilitá-la, crie um arquivo `.env` na raiz do projeto:

```dotenv
SMTP_URL=smtp://usuario:senha@smtp.exemplo.com:587
PUBLIC_URL=http://localhost:3000
```

Substitua os valores pelos dados do seu servidor SMTP e execute novamente `docker compose up --build -d`. `PUBLIC_URL` deve ser o endereço pelo qual os usuários acessam a aplicação. O arquivo `.env` está listado no `.gitignore`; não compartilhe nem versione credenciais reais.

## Testes

Com o container em execução, rode os testes de integração dentro dele:

```powershell
docker compose exec conecta npm test
```

## Estrutura principal

- `server.js`: servidor Express, autenticação, rotas e acesso ao SQLite.
- `public/`: páginas HTML, estilos e JavaScript do navegador.
- `tests/app.test.js`: testes de integração dos principais fluxos.
- `compose.yaml` e `Dockerfile`: configuração de build e execução via Docker.
