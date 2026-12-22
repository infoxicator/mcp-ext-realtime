# Two of these run side by side, one as the server and one as the host. tc changes only their own network.
FROM node:24-bookworm-slim
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends iproute2 iputils-ping ethtool ffmpeg >/dev/null && rm -rf /var/lib/apt/lists/*
WORKDIR /lab
COPY package.json ./
RUN npm install --no-audit --no-fund --loglevel=error
