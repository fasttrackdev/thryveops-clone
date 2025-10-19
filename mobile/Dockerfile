# mobile/Dockerfile

FROM node:20

# Set working directory
WORKDIR /app

# Install global expo-cli
RUN npm install -g expo-cli

# Copy package files and install dependencies
COPY package.json package-lock.json ./
RUN npm install

# Copy the rest of the app
COPY . .

CMD ["npm", "run", "web"]
